import Groq from 'groq-sdk';
import type { Logger } from '../logger';
import {
  AiError,
  type ChatMessage,
  type CompleteOptions,
  type CompletionResult,
  type LlmClient,
  type StreamHandle,
  type StreamOptions,
} from './types';

interface GroqLlmOptions {
  apiKey: string;
  baseURL?: string;
  timeoutMs: number;
  reasoningEffort: 'low' | 'medium' | 'high';
  logger: Logger;
}

/** Groq-hosted models via the official SDK, with provider errors normalized into AiError. */
export class GroqLlm implements LlmClient {
  private readonly client: Groq;

  constructor(private readonly opts: GroqLlmOptions) {
    // Retries are handled by callers (fallback models for chat, job backoff for summaries).
    this.client = new Groq({ apiKey: opts.apiKey, baseURL: opts.baseURL, timeout: opts.timeoutMs, maxRetries: 0 });
  }

  /** gpt-oss models reason before answering; keep effort low for latency and hide the reasoning text. */
  private reasoningParams(model: string) {
    return /gpt-oss/i.test(model) ? { reasoning_effort: this.opts.reasoningEffort, include_reasoning: false } : {};
  }

  async complete(o: CompleteOptions): Promise<CompletionResult> {
    try {
      const res = await this.client.chat.completions.create(
        {
          model: o.model,
          messages: o.messages as ChatMessage[],
          max_completion_tokens: o.maxTokens,
          temperature: o.temperature ?? 0.2,
          ...this.reasoningParams(o.model),
          ...(o.jsonSchema
            ? {
                response_format: {
                  type: 'json_schema' as const,
                  json_schema: { name: o.jsonSchema.name, schema: o.jsonSchema.schema, strict: true },
                },
              }
            : {}),
        },
        { signal: o.signal },
      );
      return {
        text: res.choices[0]?.message?.content ?? '',
        model: res.model,
        usage: { promptTokens: res.usage?.prompt_tokens, completionTokens: res.usage?.completion_tokens },
      };
    } catch (err) {
      throw normalizeGroqError(err);
    }
  }

  async stream(o: StreamOptions): Promise<StreamHandle> {
    let lastError: AiError | null = null;
    for (const model of o.models) {
      try {
        return await this.startStream(model, o);
      } catch (err) {
        if (o.signal?.aborted) throw err;
        const e = err instanceof AiError ? err : normalizeGroqError(err);
        lastError = e;
        if (!isFallbackWorthy(e)) throw e;
        this.opts.logger.warn({ model, kind: e.kind }, 'llm model unavailable, trying fallback');
      }
    }
    throw lastError ?? new AiError('unavailable', 'No model configured');
  }

  private async startStream(model: string, o: StreamOptions): Promise<StreamHandle> {
    let stream;
    try {
      stream = await this.client.chat.completions.create(
        {
          model,
          messages: o.messages as ChatMessage[],
          max_completion_tokens: o.maxTokens,
          temperature: o.temperature ?? 0.2,
          stream: true,
          ...this.reasoningParams(model),
        },
        { signal: o.signal },
      );
    } catch (err) {
      throw normalizeGroqError(err);
    }

    const iterator = stream[Symbol.asyncIterator]();
    // Read the first chunk before committing to this model, so failures that
    // surface on the first read can still fall back to the next model.
    let first: IteratorResult<Groq.Chat.Completions.ChatCompletionChunk>;
    try {
      first = await iterator.next();
    } catch (err) {
      throw normalizeGroqError(err);
    }

    let text = '';
    let promptTokens: number | undefined;
    let completionTokens: number | undefined;
    let settle!: { resolve: (r: CompletionResult) => void; reject: (e: unknown) => void };
    const result = new Promise<CompletionResult>((resolve, reject) => (settle = { resolve, reject }));
    result.catch(() => {}); // the consumer observes errors through the iterator

    async function* deltas(): AsyncGenerator<string> {
      try {
        let current = first;
        while (!current.done) {
          const chunk = current.value;
          const delta = chunk.choices[0]?.delta?.content;
          const usage = chunk.x_groq?.usage;
          if (usage) {
            promptTokens = usage.prompt_tokens ?? promptTokens;
            completionTokens = usage.completion_tokens ?? completionTokens;
          }
          if (delta) {
            text += delta;
            yield delta;
          }
          current = await iterator.next();
        }
        settle.resolve({ text, model, usage: { promptTokens, completionTokens } });
      } catch (err) {
        const e = normalizeGroqError(err);
        settle.reject(e);
        throw e;
      }
    }
    return { deltas: deltas(), result };
  }
}

export function isFallbackWorthy(e: AiError): boolean {
  return e.kind === 'rate_limited' || e.kind === 'unavailable' || e.kind === 'timeout';
}

export function normalizeGroqError(err: unknown): AiError {
  if (err instanceof AiError) return err;
  if (err instanceof Groq.APIUserAbortError || (err as { name?: string })?.name === 'AbortError') {
    return new AiError('timeout', 'Request aborted');
  }
  if (err instanceof Groq.APIConnectionTimeoutError) return new AiError('timeout', 'The AI service timed out');
  if (err instanceof Groq.APIConnectionError) return new AiError('unavailable', 'Could not reach the AI service');
  if (err instanceof Groq.APIError) {
    const status = err.status ?? 0;
    const body = JSON.stringify(err.error ?? {}).toLowerCase() + ' ' + String(err.message).toLowerCase();
    if (status === 429) return new AiError('rate_limited', 'The AI service is rate-limited', retryAfter(err.headers));
    if (status === 401 || status === 403) return new AiError('auth', 'The AI service rejected our API key');
    if (
      status === 404 ||
      body.includes('decommissioned') ||
      body.includes('model_not_found') ||
      body.includes('does not exist')
    ) {
      return new AiError('unavailable', 'The configured AI model is not available');
    }
    if (status === 400 || status === 413 || status === 422)
      return new AiError('bad_request', 'The AI request was rejected');
    return new AiError('unavailable', `The AI service returned an error (${status})`);
  }
  return new AiError('unavailable', 'The AI service failed unexpectedly');
}

function retryAfter(headers: Headers | undefined): number | undefined {
  const raw = headers?.get?.('retry-after');
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.max(1, Math.ceil(seconds));
  const date = Date.parse(raw);
  return Number.isFinite(date) ? Math.max(1, Math.ceil((date - Date.now()) / 1000)) : undefined;
}
