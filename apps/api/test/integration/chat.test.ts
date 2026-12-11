import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import type { Agent } from 'supertest';
import type { ChatStreamEvent, MessageDTO } from '@footnote/shared';
import { createApp } from '../../src/app';
import { documentsRouter } from '../../src/documents/routes';
import { conversationsRouter } from '../../src/chat/routes';
import { REPLIES } from '../../src/chat/answer';
import { drainJobs } from '../../src/jobs/worker';
import { AiError, type Reranker } from '../../src/ai/types';
import { createTestContext, ORIGIN, signUp, type TestContext } from '../helpers/context';
import { defaultScript } from '../helpers/scripted-llm';

let t: TestContext;
let app: Express;
const routes = { documents: documentsRouter, conversations: conversationsRouter };

beforeAll(() => {
  t = createTestContext();
  app = createApp(t.ctx, routes);
});
afterAll(() => t.close());
beforeEach(() => {
  t.llm.script = defaultScript;
  t.llm.delayMs = 0;
});

const HANDBOOK = `# Employee Handbook

## Annual leave
Employees receive 25 days of paid annual leave per calendar year. Unused leave expires on 31 March of the following year.

## Notice period
Permanent staff must give 90 days written notice before resigning.

## Expenses
Travel expenses are reimbursed within 30 days of submitting a receipt.
`;

const RECIPES = `# Recipes

## Tomato soup
Simmer 800 grams of tomatoes with onion and garlic for 40 minutes, then blend until smooth.
`;

function text(res: NodeJS.ReadableStream, cb: (err: Error | null, body: string) => void) {
  let body = '';
  res.on('data', (c: Buffer) => (body += c.toString('utf8')));
  res.on('end', () => cb(null, body));
}

type Done = Extract<ChatStreamEvent, { type: 'done' }>;
type Failed = Extract<ChatStreamEvent, { type: 'error' }>;

async function ask(agent: Agent, conversationId: string, content: string) {
  const res = await agent
    .post(`/conversations/${conversationId}/messages`)
    .set('Origin', ORIGIN)
    .send({ content })
    .buffer(true)
    .parse(text as never);
  const raw = String(res.body);
  if (!String(res.headers['content-type']).startsWith('text/event-stream')) {
    return {
      status: res.status,
      events: [] as ChatStreamEvent[],
      json: JSON.parse(raw) as { error: { code: string } },
    };
  }
  const events = raw
    .split('\n\n')
    .filter((block) => block.startsWith('data: '))
    .map((block) => JSON.parse(block.slice(6)) as ChatStreamEvent);
  return { status: res.status, events, json: null };
}

const finalMessage = (events: ChatStreamEvent[]): MessageDTO => {
  const last = events[events.length - 1];
  if (last?.type === 'done') return (last as Done).message;
  throw new Error(`stream did not finish with done: ${JSON.stringify(last)}`);
};

async function upload(agent: Agent, content: string, filename: string): Promise<string> {
  const res = await agent.post('/documents').set('Origin', ORIGIN).attach('file', Buffer.from(content), { filename });
  if (res.status !== 201) throw new Error(`upload failed: ${JSON.stringify(res.body)}`);
  return res.body.document.id as string;
}

async function newConversation(agent: Agent, documentIds?: string[]): Promise<string> {
  const res = await agent
    .post('/conversations')
    .set('Origin', ORIGIN)
    .send(documentIds ? { documentIds } : {});
  if (res.status !== 201) throw new Error(`create conversation failed: ${JSON.stringify(res.body)}`);
  return res.body.conversation.id as string;
}

async function userWithHandbook(appUnderTest = app, ctx = t) {
  const user = await signUp(appUnderTest);
  const documentId = await upload(user.agent, HANDBOOK, 'Handbook.txt');
  await drainJobs(ctx.ctx);
  return { ...user, documentId };
}

const streamCalls = (ctx = t) => ctx.llm.calls.filter((c) => c.kind === 'stream');
const plannerCalls = (ctx = t) =>
  ctx.llm.calls.filter((c) => c.kind === 'complete' && c.messages[0]?.content.includes('query planner'));

describe('chat', () => {
  it('streams a grounded answer with citations and saves the exchange', async () => {
    const u = await userWithHandbook();
    const conv = await newConversation(u.agent);
    t.llm.calls.length = 0;

    const r = await ask(u.agent, conv, 'How many days of annual leave do employees get?');
    expect(r.status).toBe(200);
    const types = r.events.map((e) => e.type);
    expect(types[0]).toBe('start');
    expect(types.indexOf('sources')).toBeLessThan(types.indexOf('delta'));
    expect(types.at(-1)).toBe('done');

    const message = finalMessage(r.events);
    expect(message.status).toBe('answered');
    expect(message.content).toContain('[1]');
    expect(message.citations[0]).toMatchObject({ n: 1, documentId: u.documentId, versionNumber: 1, superseded: false });
    expect(message.citations[0]!.text).toContain('25 days');
    expect(plannerCalls()).toHaveLength(0); // first questions need no planner call
    expect(streamCalls()).toHaveLength(1);

    const detail = await u.agent.get(`/conversations/${conv}`);
    expect(detail.body.conversation.title).toBe('How many days of annual leave do employees get?');
    expect(detail.body.messages.map((m: MessageDTO) => [m.role, m.status])).toEqual([
      ['user', 'complete'],
      ['assistant', 'answered'],
    ]);
  });

  it('says it could not find the answer instead of guessing', async () => {
    const u = await userWithHandbook();
    const conv = await newConversation(u.agent);
    t.llm.script = (messages, kind) => (kind === 'stream' ? 'NO_ANSWER' : defaultScript(messages));

    const r = await ask(u.agent, conv, 'What is the parking policy?');
    const message = finalMessage(r.events);
    expect(message).toMatchObject({ status: 'not_found', content: REPLIES.notFound, citations: [] });
    expect(r.events.some((e) => e.type === 'delta')).toBe(false); // the sentinel never reaches the user
  });

  it('skips the model entirely when nothing relevant is found', async () => {
    const unrelated: Reranker = { model: 'stub', warmup: async () => {}, score: async (_q, p) => p.map(() => -11) };
    const g = createTestContext({}, unrelated);
    const gated = createApp(g.ctx, routes);
    try {
      const u = await userWithHandbook(gated, g);
      const conv = await newConversation(u.agent);
      g.llm.calls.length = 0;

      const r = await ask(u.agent, conv, 'What is the capital of Mongolia?');
      expect(finalMessage(r.events).status).toBe('not_found');
      expect(streamCalls(g)).toHaveLength(0);

      // Keyword overlap with the documents means the model still gets to decide.
      await ask(u.agent, conv, 'Tell me about annual leave');
      expect(streamCalls(g)).toHaveLength(1);
    } finally {
      await g.close();
    }
  });

  it('marks uncited answers and unsupported figures as unverified, and removes invalid citations', async () => {
    const u = await userWithHandbook();
    const conv = await newConversation(u.agent);
    const answerWith = (answer: string) => {
      t.llm.script = (messages, kind) => (kind === 'stream' ? answer : defaultScript(messages));
    };

    answerWith('Employees get generous leave.');
    let message = finalMessage((await ask(u.agent, conv, 'How much leave do employees get?')).events);
    expect(message.status).toBe('unverified');
    expect(message.notice).toMatch(/doesn't cite/);

    answerWith('Employees get 40 days of leave [1].');
    message = finalMessage((await ask(u.agent, conv, 'How much leave do employees get?')).events);
    expect(message.status).toBe('unverified');
    expect(message.notice).toContain('40');

    answerWith('Employees get 25 days of leave [1][9].');
    message = finalMessage((await ask(u.agent, conv, 'How much leave do employees get?')).events);
    expect(message).toMatchObject({ status: 'answered', content: 'Employees get 25 days of leave [1].', notice: null });
    expect(message.citations.map((c) => c.n)).toEqual([1]);
  });

  it('reads citations written in the fullwidth brackets gpt-oss models use', async () => {
    const u = await userWithHandbook();
    const conv = await newConversation(u.agent);
    t.llm.script = (messages, kind) =>
      kind === 'stream' ? 'Employees get 25 days of leave【1】.' : defaultScript(messages);

    const message = finalMessage((await ask(u.agent, conv, 'How much leave do employees get?')).events);
    expect(message).toMatchObject({ status: 'answered', content: 'Employees get 25 days of leave[1].', notice: null });
    expect(message.citations.map((c) => c.n)).toEqual([1]);
  });

  it('answers small talk and an empty library without calling the model', async () => {
    const u = await signUp(app);
    const conv = await newConversation(u.agent);
    t.llm.calls.length = 0;
    const empty = finalMessage((await ask(u.agent, conv, 'What is the leave policy?')).events);
    expect(empty).toMatchObject({ status: 'info', content: REPLIES.noDocuments });

    await upload(u.agent, HANDBOOK, 'Handbook.txt');
    await drainJobs(t.ctx);
    t.llm.calls.length = 0;
    const hello = finalMessage((await ask(u.agent, conv, 'hi!')).events);
    expect(hello.status).toBe('info');
    expect(t.llm.calls).toHaveLength(0);
  });

  it('rewrites follow-up questions using the conversation', async () => {
    const u = await userWithHandbook();
    const conv = await newConversation(u.agent);
    await ask(u.agent, conv, 'How many days of annual leave do employees get?');
    t.llm.calls.length = 0;

    const r = await ask(u.agent, conv, 'And how long is the notice period?');
    expect(finalMessage(r.events).status).toBe('answered');
    const planner = plannerCalls();
    expect(planner).toHaveLength(1);
    expect(planner[0]!.messages[1]!.content).toContain('How many days of annual leave');
    const answerPrompt = streamCalls()[0]!.messages[1]!.content;
    expect(answerPrompt).toContain('<conversation>');
  });

  it('answers from the new version after an update and flags citations of the old one', async () => {
    const u = await userWithHandbook();
    const conv = await newConversation(u.agent);
    const first = finalMessage((await ask(u.agent, conv, 'How many days of annual leave do employees get?')).events);
    expect(first.citations[0]!.versionNumber).toBe(1);

    const updated = HANDBOOK.replace('25 days of paid annual leave', '28 days of paid annual leave');
    const res = await u.agent
      .post(`/documents/${u.documentId}/versions`)
      .set('Origin', ORIGIN)
      .attach('file', Buffer.from(updated), { filename: 'Handbook.txt' });
    expect(res.status).toBe(201);
    await drainJobs(t.ctx);

    const detail = await u.agent.get(`/conversations/${conv}`);
    const old = (detail.body.messages as MessageDTO[]).find((m) => m.role === 'assistant')!;
    expect(old.citations[0]!.superseded).toBe(true);

    t.llm.calls.length = 0;
    const second = finalMessage((await ask(u.agent, conv, 'How many days of annual leave do employees get?')).events);
    expect(second.citations.every((c) => c.versionNumber === 2 && !c.superseded)).toBe(true);
    expect(second.citations[0]!.text).toContain('28 days');
    // The earlier answer came from the replaced version, so it is withheld from the prompt.
    const prompt = streamCalls()[0]!.messages[1]!.content;
    expect(prompt).not.toContain('25 days');
    expect(prompt).toContain('omitted');
  });

  it('erases answers that drew on a document when it is deleted', async () => {
    const u = await userWithHandbook();
    const conv = await newConversation(u.agent);
    const answer = finalMessage((await ask(u.agent, conv, 'What is the notice period?')).events);
    expect(answer.status).toBe('answered');

    expect((await u.agent.delete(`/documents/${u.documentId}`).set('Origin', ORIGIN)).status).toBe(204);

    const detail = await u.agent.get(`/conversations/${conv}`);
    const [question, redacted] = detail.body.messages as MessageDTO[];
    expect(question).toMatchObject({ role: 'user', content: 'What is the notice period?' });
    expect(redacted).toMatchObject({ role: 'assistant', status: 'redacted', content: '', citations: [] });
  });

  it('limits a conversation to the documents chosen for it', async () => {
    const u = await userWithHandbook();
    const recipes = await upload(u.agent, RECIPES, 'Recipes.txt');
    await drainJobs(t.ctx);
    const conv = await newConversation(u.agent, [recipes]);

    const r = await ask(u.agent, conv, 'How many days of annual leave do employees get?');
    const sources = r.events.find((e) => e.type === 'sources');
    expect(sources && sources.type === 'sources' && sources.sources.every((s) => s.documentId === recipes)).toBe(true);
  });

  it('keeps conversations and documents private to their owner', async () => {
    const a = await userWithHandbook();
    const conv = await newConversation(a.agent);
    await ask(a.agent, conv, 'What is the notice period?');
    const b = await signUp(app);

    expect((await b.agent.get(`/conversations/${conv}`)).status).toBe(404);
    expect((await b.agent.patch(`/conversations/${conv}`).set('Origin', ORIGIN).send({ title: 'x' })).status).toBe(404);
    expect((await b.agent.delete(`/conversations/${conv}`).set('Origin', ORIGIN)).status).toBe(404);
    const intrude = await ask(b.agent, conv, 'What is the notice period?');
    expect(intrude.status).toBe(404);
    expect(intrude.json?.error.code).toBe('NOT_FOUND');

    const scoped = await b.agent
      .post('/conversations')
      .set('Origin', ORIGIN)
      .send({ documentIds: [a.documentId] });
    expect(scoped.status).toBe(400);

    // B's own questions never retrieve A's passages.
    await upload(b.agent, RECIPES, 'Recipes.txt');
    await drainJobs(t.ctx);
    const own = await newConversation(b.agent);
    const r = await ask(b.agent, own, 'What is the notice period for permanent staff?');
    const sources = r.events.flatMap((e) => (e.type === 'sources' ? e.sources : []));
    expect(sources.length).toBeGreaterThan(0);
    expect(sources.some((s) => s.documentId === a.documentId)).toBe(false);
    expect(sources.some((s) => s.text.includes('notice'))).toBe(false);
  });

  it('reports AI outages clearly and keeps the question', async () => {
    const u = await userWithHandbook();
    const conv = await newConversation(u.agent);
    t.llm.script = (messages, kind) => {
      if (kind === 'stream') throw new AiError('rate_limited', 'Rate limit reached', 20);
      return defaultScript(messages);
    };

    const r = await ask(u.agent, conv, 'What is the notice period?');
    const last = r.events.at(-1) as Failed;
    expect(last.type).toBe('error');
    expect(last.error).toMatchObject({ code: 'RATE_LIMITED', retryAfterSeconds: 20 });
    expect(last.message?.status).toBe('error');

    const detail = await u.agent.get(`/conversations/${conv}`);
    expect(detail.body.messages.map((m: MessageDTO) => m.status)).toEqual(['complete', 'error']);
  });

  it('keeps a stopped answer as stopped when the client disconnects mid-stream', async () => {
    const u = await userWithHandbook();
    const conv = await newConversation(u.agent);
    t.llm.delayMs = 40;

    // A real socket, so the client can hang up halfway through the answer.
    const server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const { port } = server.address() as AddressInfo;
      const controller = new AbortController();
      const res = await fetch(`http://127.0.0.1:${port}/conversations/${conv}/messages`, {
        method: 'POST',
        headers: { origin: ORIGIN, cookie: u.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ content: 'How many days of annual leave do employees get?' }),
        signal: controller.signal,
      });
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let seen = '';
      while (!seen.includes('"type":"delta"')) {
        const { value, done } = await reader.read();
        if (done) break;
        seen += decoder.decode(value, { stream: true });
      }
      controller.abort();

      let saved: MessageDTO | undefined;
      for (let i = 0; i < 50 && !saved; i++) {
        await new Promise((r) => setTimeout(r, 100));
        const detail = await u.agent.get(`/conversations/${conv}`);
        const last = detail.body.messages.at(-1) as MessageDTO | undefined;
        if (last?.role === 'assistant') saved = last;
      }
      expect(saved?.status).toBe('stopped');
      expect(saved!.content.length).toBeGreaterThan(0);
      expect(saved!.content.length).toBeLessThan('According to the document: '.length + 20);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it('summarizes a document from passages spread across it', async () => {
    const u = await userWithHandbook();
    const conv = await newConversation(u.agent);
    t.llm.calls.length = 0;
    const r = await ask(u.agent, conv, 'Summarize this document');
    const message = finalMessage(r.events);
    expect(message.status).toBe('answered');
    expect(message.citations[0]!.documentId).toBe(u.documentId);
    expect(streamCalls()).toHaveLength(1);
  });
});
