import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import type { Agent, Response } from 'supertest';
import { eq, inArray } from 'drizzle-orm';
import { documentDisplayStatus, type DocumentDetailDTO, type DocumentDTO } from '@footnote/shared';
import { createApp } from '../../src/app';
import { documentsRouter } from '../../src/documents/routes';
import { drainJobs } from '../../src/jobs/worker';
import { withTenant } from '../../src/db/tenant';
import {
  chunks,
  conversations,
  documentFiles,
  documents,
  documentVersions,
  jobs,
  messages,
  messageSources,
} from '../../src/db/schema';
import { createTestContext, ORIGIN, signUp, type TestContext } from '../helpers/context';
import { makePdf, paragraphText } from '../helpers/fixtures';

let t: TestContext;
let app: Express;

beforeAll(() => {
  t = createTestContext();
  app = createApp(t.ctx, { documents: documentsRouter });
});
afterAll(() => t.close());

function upload(agent: Agent, data: Buffer, filename: string, fields: Record<string, string> = {}) {
  let req = agent.post('/documents').set('Origin', ORIGIN);
  for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
  return req.attach('file', data, { filename });
}

/** Distinct text content per call, so uploads never collide as duplicates by accident. */
function text(body: string): Buffer {
  return Buffer.from(`${body}\n\nReference: ${randomUUID()}\n`);
}

const doc = (res: Response) => res.body.document as DocumentDetailDTO;

/** supertest parser that keeps a binary body as a Buffer. */
function binary(
  res: { on(event: string, listener: (chunk: Buffer) => void): unknown },
  cb: (err: Error | null, body: Buffer) => void,
) {
  const parts: Buffer[] = [];
  res.on('data', (c) => parts.push(c));
  res.on('end', () => cb(null, Buffer.concat(parts)));
}

describe('documents', () => {
  it('processes a PDF end to end, generates an overview and serves the original file', async () => {
    const { agent } = await signUp(app);
    const pdf = await makePdf((d) => {
      d.fontSize(18).text('Supply Agreement', 40, 40);
      d.fontSize(11).text(paragraphText(0, 8), 40, 80, { width: 500 });
    });
    // An accented name with an en dash: non-ASCII names must survive the multipart round trip.
    const e = String.fromCharCode(0xe9);
    const filename = `Contrat de fourniture ${String.fromCharCode(0x2013)} r${e}vis${e}.pdf`;

    const res = await upload(agent, pdf, filename);
    expect(res.status).toBe(201);
    const created = doc(res);
    expect(created.title).toBe(filename.slice(0, -4));
    expect(created.fileType).toBe('pdf');
    expect(created.currentVersion).toBeNull();
    expect(created.latestVersion.status).toBe('queued');
    expect(documentDisplayStatus(created).kind).toBe('processing');

    await drainJobs(t.ctx);

    const detail = doc(await agent.get(`/documents/${created.id}`));
    expect(detail.currentVersion).toMatchObject({ status: 'ready', progress: 100, pageCount: 1, versionNumber: 1 });
    expect(detail.currentVersion!.chunkCount).toBeGreaterThan(0);
    expect(detail.summaryStatus).toBe('ready');
    expect(detail.overview?.suggestedQuestions.length).toBeGreaterThan(0);
    expect(documentDisplayStatus(detail).kind).toBe('ready');

    const file = await agent.get(`/documents/${created.id}/file`).buffer(true).parse(binary);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toBe('application/pdf');
    expect(file.headers['content-disposition']).toMatch(/^inline; filename="Contrat de fourniture _ r_vis_\.pdf"/);
    expect(file.headers['content-disposition']).toContain(
      "filename*=UTF-8''Contrat%20de%20fourniture%20%E2%80%93%20r%C3%A9vis%C3%A9.pdf",
    );
    expect(file.headers['cache-control']).toBe('private, no-store');
    expect(file.headers['content-security-policy']).toBeUndefined();
    expect(Buffer.compare(file.body as Buffer, pdf)).toBe(0);

    const me = await agent.get('/auth/me');
    expect(me.body.usage).toMatchObject({ documentCount: 1, storageBytes: pdf.length });
  });

  it('rejects unsupported, disguised, empty and missing files', async () => {
    const { agent } = await signUp(app);
    const cases: [Buffer, string, RegExp][] = [
      [Buffer.from('MZ binary'), 'setup.exe', /Unsupported file type/],
      [Buffer.from('just some text, not a PDF at all'), 'report.pdf', /isn't a PDF/],
      [Buffer.alloc(0), 'empty.txt', /empty/],
      [Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]), 'old.doc', /\.docx/],
    ];
    for (const [data, name, message] of cases) {
      const res = await upload(agent, data, name);
      expect(res.status, name).toBe(415);
      expect(res.body.error.code).toBe('UNSUPPORTED_FILE');
      expect(res.body.error.message).toMatch(message);
    }
    const none = await agent.post('/documents').set('Origin', ORIGIN).field('onConflict', 'ask');
    expect(none.status).toBe(400);
    expect((await agent.get('/documents')).body.documents).toEqual([]);
  });

  it('detects duplicate files and name conflicts, and can keep both or add a version', async () => {
    const { agent } = await signUp(app);
    const original = text('# Handbook\n\nStaff must wear badges at all times inside the building.');
    const first = await upload(agent, original, 'Handbook.txt');
    expect(first.status).toBe(201);
    const firstId = doc(first).id;
    await drainJobs(t.ctx);

    const duplicate = await upload(agent, original, 'Some other name.txt');
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error).toMatchObject({ code: 'DUPLICATE_FILE', details: { documentId: firstId } });

    const clash = await upload(agent, text('# Handbook v2\n\nBadges are optional.'), 'handbook.TXT');
    expect(clash.status).toBe(409);
    expect(clash.body.error).toMatchObject({
      code: 'DOCUMENT_EXISTS',
      details: { documentId: firstId, title: 'Handbook' },
    });

    const both = await upload(agent, text('# Another handbook\n\nDifferent team.'), 'Handbook.txt', {
      onConflict: 'keep_both',
    });
    expect(both.status).toBe(201);
    expect(doc(both).title).toBe('Handbook (2)');

    const version = await upload(agent, text('# Handbook\n\nBadges are required.'), 'Handbook.txt', {
      onConflict: 'new_version',
    });
    expect(version.status).toBe(201);
    expect(doc(version).id).toBe(firstId);
    expect(doc(version).latestVersion.versionNumber).toBe(2);
    expect(doc(version).currentVersion?.versionNumber).toBe(1);

    const rename = await agent
      .patch(`/documents/${doc(both).id}`)
      .set('Origin', ORIGIN)
      .send({ title: 'HANDBOOK' });
    expect(rename.status).toBe(409);
    const renamed = await agent
      .patch(`/documents/${doc(both).id}`)
      .set('Origin', ORIGIN)
      .send({ title: 'Team handbook' });
    expect(renamed.status).toBe(200);
    expect(doc(renamed).title).toBe('Team handbook');
  });

  it('switches to a new version atomically and purges the old one', async () => {
    const { agent } = await signUp(app);
    const v1 = await upload(
      agent,
      text('# Leave policy\n\nEmployees receive 20 days of annual leave each year.'),
      'Leave.txt',
    );
    const id = doc(v1).id;
    await drainJobs(t.ctx);

    const v2 = await agent
      .post(`/documents/${id}/versions`)
      .set('Origin', ORIGIN)
      .attach('file', text('# Leave policy\n\nEmployees receive 25 days of annual leave each year.'), {
        filename: 'Leave 2026.txt',
      });
    expect(v2.status).toBe(201);
    expect(doc(v2).currentVersion?.versionNumber).toBe(1); // answers still come from v1
    expect(documentDisplayStatus(doc(v2)).kind).toBe('updating');

    const tooSoon = await agent
      .post(`/documents/${id}/versions`)
      .set('Origin', ORIGIN)
      .attach('file', text('# Leave policy\n\n30 days.'), { filename: 'Leave.txt' });
    expect(tooSoon.status).toBe(409);
    expect(tooSoon.body.error.code).toBe('CONFLICT');

    await drainJobs(t.ctx);

    const detail = doc(await agent.get(`/documents/${id}`));
    expect(detail.currentVersion?.versionNumber).toBe(2);
    expect(detail.versions.map((v) => [v.versionNumber, v.status])).toEqual([
      [2, 'ready'],
      [1, 'superseded'],
    ]);
    const v1Id = detail.versions[1]!.id;
    const v2Id = detail.versions[0]!.id;

    const rows = await t.ctx.db.select().from(chunks).where(eq(chunks.documentId, id));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.versionId === v2Id)).toBe(true);
    const content = rows.map((r) => r.content).join('\n');
    expect(content).toContain('25 days');
    expect(content).not.toContain('20 days');

    const files = await t.ctx.db
      .select({ versionId: documentFiles.versionId })
      .from(documentFiles)
      .where(inArray(documentFiles.versionId, [v1Id, v2Id]));
    expect(files.map((f) => f.versionId)).toEqual([v2Id]);
    const [old] = await t.ctx.db.select().from(documentVersions).where(eq(documentVersions.id, v1Id));
    expect(old?.overview).toBeNull();
  });

  it('keeps the current version live when a new version fails, and can retry', async () => {
    const { agent } = await signUp(app);
    const v1 = await upload(agent, text('# Prices\n\nThe standard plan costs 40 euros per month.'), 'Prices.txt');
    const id = doc(v1).id;
    await drainJobs(t.ctx);

    // A PDF with no text layer (a "scanned" document): processing must fail with a clear reason.
    const scanned = await makePdf((d) => {
      d.rect(60, 60, 300, 400).fill('#333333');
    });
    const v2 = await agent
      .post(`/documents/${id}/versions`)
      .set('Origin', ORIGIN)
      .attach('file', scanned, { filename: 'Prices.pdf' });
    expect(v2.status).toBe(201);
    await drainJobs(t.ctx);

    let detail = doc(await agent.get(`/documents/${id}`));
    expect(detail.currentVersion).toMatchObject({ versionNumber: 1, status: 'ready' });
    expect(detail.latestVersion).toMatchObject({ versionNumber: 2, status: 'failed' });
    expect(detail.latestVersion.error).toMatch(/scanned/);
    expect(detail.fileType).toBe('txt');
    const status = documentDisplayStatus(detail);
    expect(status.kind).toBe('update_failed');

    const retry = await agent.post(`/documents/${id}/retry`).set('Origin', ORIGIN);
    expect(retry.status).toBe(200);
    expect(doc(retry).latestVersion.status).toBe('queued');
    await drainJobs(t.ctx);
    detail = doc(await agent.get(`/documents/${id}`));
    expect(detail.latestVersion.status).toBe('failed');

    const again = await agent.post(`/documents/${id}/retry`).set('Origin', ORIGIN);
    expect(again.status).toBe(200); // still failed, so retrying is allowed again
    await drainJobs(t.ctx);
  });

  it('deletes a document completely and redacts answers that drew on it', async () => {
    const { agent, user } = await signUp(app);
    const res = await upload(
      agent,
      text('# Salaries\n\nThe engineering budget for 2026 is 1.2 million.'),
      'Budget.txt',
    );
    const id = doc(res).id;
    await drainJobs(t.ctx);
    const versionIds = (await t.ctx.db.select().from(documentVersions).where(eq(documentVersions.documentId, id))).map(
      (v) => v.id,
    );

    // A chat that used the document (written directly: the chat API is tested separately).
    const [conv] = await t.ctx.db
      .insert(conversations)
      .values({ userId: user.id, documentIds: [id] })
      .returning();
    const [question] = await t.ctx.db
      .insert(messages)
      .values({
        conversationId: conv!.id,
        userId: user.id,
        role: 'user',
        content: 'What is the budget?',
        status: 'complete',
      })
      .returning();
    const [answer] = await t.ctx.db
      .insert(messages)
      .values({
        conversationId: conv!.id,
        userId: user.id,
        role: 'assistant',
        content: 'The engineering budget for 2026 is 1.2 million [1].',
        status: 'answered',
        citations: [
          {
            n: 1,
            chunkId: randomUUID(),
            documentId: id,
            versionId: versionIds[0]!,
            versionNumber: 1,
            documentTitle: 'Budget',
            pageStart: null,
            pageEnd: null,
            headingPath: 'Salaries',
            text: 'The engineering budget for 2026 is 1.2 million.',
          },
        ],
      })
      .returning();
    await t.ctx.db.insert(messageSources).values({ messageId: answer!.id, documentId: id, userId: user.id });

    const del = await agent.delete(`/documents/${id}`).set('Origin', ORIGIN);
    expect(del.status).toBe(204);

    expect(await t.ctx.db.select().from(documents).where(eq(documents.id, id))).toHaveLength(0);
    expect(await t.ctx.db.select().from(documentVersions).where(eq(documentVersions.documentId, id))).toHaveLength(0);
    expect(await t.ctx.db.select().from(chunks).where(eq(chunks.documentId, id))).toHaveLength(0);
    expect(
      await t.ctx.db
        .select({ v: documentFiles.versionId })
        .from(documentFiles)
        .where(inArray(documentFiles.versionId, versionIds)),
    ).toHaveLength(0);
    expect(await t.ctx.db.select().from(jobs).where(inArray(jobs.versionId, versionIds))).toHaveLength(0);

    const [redacted] = await t.ctx.db.select().from(messages).where(eq(messages.id, answer!.id));
    expect(redacted).toMatchObject({ content: '', status: 'redacted', citations: [] });
    expect(redacted!.redactedAt).toBeInstanceOf(Date);
    const [kept] = await t.ctx.db.select().from(messages).where(eq(messages.id, question!.id));
    expect(kept!.content).toBe('What is the budget?');
    const [scope] = await t.ctx.db.select().from(conversations).where(eq(conversations.id, conv!.id));
    expect(scope!.documentIds).toEqual([]);

    expect((await agent.get(`/documents/${id}`)).status).toBe(404);
    expect((await agent.get('/auth/me')).body.usage).toMatchObject({ documentCount: 0, storageBytes: 0 });
  });

  it("never exposes one user's documents to another", async () => {
    const a = await signUp(app);
    const b = await signUp(app);
    const content = text('# Secret plan\n\nWe will launch the product in March.');
    const res = await upload(a.agent, content, 'Plan.txt');
    const id = doc(res).id;
    await drainJobs(t.ctx);

    expect((await b.agent.get('/documents')).body.documents).toEqual([]);
    const attempts = [
      b.agent.get(`/documents/${id}`),
      b.agent.get(`/documents/${id}/file`),
      b.agent.patch(`/documents/${id}`).set('Origin', ORIGIN).send({ title: 'Mine now' }),
      b.agent.delete(`/documents/${id}`).set('Origin', ORIGIN),
      b.agent.post(`/documents/${id}/retry`).set('Origin', ORIGIN),
      b.agent
        .post(`/documents/${id}/versions`)
        .set('Origin', ORIGIN)
        .attach('file', text('# Overwrite\n\nReplaced by someone else.'), { filename: 'x.txt' }),
    ];
    for (const attempt of attempts) expect((await attempt).status).toBe(404);

    // The duplicate check is per user: B uploading the same bytes learns nothing about A.
    const same = await upload(b.agent, content, 'Plan.txt');
    expect(same.status).toBe(201);
    expect(doc(same).id).not.toBe(id);

    // Row-level security: an unfiltered query in B's scope sees only B's rows.
    const seenByB = await withTenant(t.ctx.db, b.user.id, (tx) => tx.select({ userId: chunks.userId }).from(chunks));
    expect(seenByB.every((r) => r.userId === b.user.id)).toBe(true);
    const seenByA = await withTenant(t.ctx.db, a.user.id, (tx) => tx.select({ userId: chunks.userId }).from(chunks));
    expect(seenByA.length).toBeGreaterThan(0);
    expect(seenByA.every((r) => r.userId === a.user.id)).toBe(true);

    const stillThere = doc(await a.agent.get(`/documents/${id}`));
    expect(stillThere.title).toBe('Plan');
  });

  it('enforces the per-user document quota', async () => {
    const q = createTestContext({ MAX_DOCUMENTS_PER_USER: '2' });
    const quotaApp = createApp(q.ctx, { documents: documentsRouter });
    try {
      const { agent } = await signUp(quotaApp);
      for (const n of [1, 2]) {
        expect((await upload(agent, text(`# Doc ${n}\n\nContent number ${n}.`), `doc-${n}.txt`)).status).toBe(201);
      }
      const third = await upload(agent, text('# Doc 3\n\nContent number 3.'), 'doc-3.txt');
      expect(third.status).toBe(403);
      expect(third.body.error.code).toBe('QUOTA_EXCEEDED');
      const listed = (await agent.get('/documents')).body.documents as DocumentDTO[];
      expect(listed).toHaveLength(2);
    } finally {
      await drainJobs(q.ctx);
      await q.close();
    }
  });
});
