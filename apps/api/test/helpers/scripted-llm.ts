import type {
  ChatMessage,
  CompleteOptions,
  CompletionResult,
  LlmClient,
  StreamHandle,
  StreamOptions,
} from '../../src/ai/types';

export type ScriptFn = (messages: ChatMessage[], kind: 'complete' | 'stream', model: string) => string;

/**
 * Test double for the LLM. By default it behaves like a well-grounded model:
 * the planner returns a lookup of the latest question, summaries return valid
 * JSON, and answers quote the first passage with a [1] citation.
 */
export class ScriptedLlm implements LlmClient {
  readonly calls: { kind: 'complete' | 'stream'; model: string; messages: ChatMessage[] }[] = [];
  script: ScriptFn;
  /** Pause between streamed pieces, to give tests time to stop an answer. */
  delayMs = 0;

  constructor(script?: ScriptFn) {
    this.script = script ?? defaultScript;
  }

  async complete(opts: CompleteOptions): Promise<CompletionResult> {
    this.calls.push({ kind: 'complete', model: opts.model, messages: opts.messages });
    return { text: this.script(opts.messages, 'complete', opts.model), model: opts.model, usage: {} };
  }

  async stream(opts: StreamOptions): Promise<StreamHandle> {
    const model = opts.models[0]!;
    this.calls.push({ kind: 'stream', model, messages: opts.messages });
    const text = this.script(opts.messages, 'stream', model);
    const pieces = text.match(/.{1,12}/gs) ?? [];
    const delayMs = this.delayMs;
    let resolveResult!: (r: CompletionResult) => void;
    const result = new Promise<CompletionResult>((r) => (resolveResult = r));
    async function* deltas() {
      let sent = '';
      for (const p of pieces) {
        if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
        // Like the real SDK: an aborted stream just ends, it doesn't throw.
        if (opts.signal?.aborted) break;
        sent += p;
        yield p;
      }
      resolveResult({ text: sent, model, usage: {} });
    }
    return { deltas: deltas(), result };
  }
}

export function defaultScript(messages: ChatMessage[]): string {
  const system = messages[0]?.content ?? '';
  const user = messages[messages.length - 1]?.content ?? '';
  if (system.includes('query planner')) {
    const latest = /Latest message:\s*([\s\S]*)$/.exec(user)?.[1]?.trim() ?? user;
    return JSON.stringify({ type: 'lookup', query: latest });
  }
  if (system.includes('overview of a document')) {
    return JSON.stringify({
      documentType: 'Test document',
      summary: 'A short test summary.',
      keyPoints: ['Point one', 'Point two', 'Point three'],
      suggestedQuestions: ['What is this about?', 'Who is involved?', 'What are the dates?'],
    });
  }
  const firstSource = /<source id="1"[^>]*>\n?([\s\S]*?)<\/source>/.exec(user)?.[1] ?? '';
  const sentence = firstSource.split(/(?<=[.!?])\s/)[0]?.trim();
  return sentence ? `According to the document: ${sentence} [1]` : 'NO_ANSWER';
}
