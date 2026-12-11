/**
 * Interfaces for every AI dependency. Production wires in on-device ONNX
 * models and Groq; tests wire in deterministic fakes. Nothing outside src/ai
 * imports a concrete implementation.
 */

export interface Embedder {
  readonly model: string;
  readonly dimensions: number;
  /** Embed passages for indexing. Returns unit-length vectors. */
  embedDocuments(texts: string[]): Promise<number[][]>;
  /** Embed a search query (some models use a different prompt for queries). */
  embedQuery(text: string): Promise<number[]>;
  /** Load weights ahead of the first request. */
  warmup(): Promise<void>;
}

export interface Reranker {
  readonly model: string;
  /** Relevance score per passage (higher = more relevant). Scores are raw logits. */
  score(query: string, passages: string[]): Promise<number[]>;
  warmup(): Promise<void>;
}

export type ChatRole = 'system' | 'user' | 'assistant';
export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export interface CompletionUsage {
  promptTokens?: number;
  completionTokens?: number;
}

export interface JsonSchemaSpec {
  name: string;
  schema: Record<string, unknown>;
}

export interface CompleteOptions {
  model: string;
  messages: ChatMessage[];
  maxTokens: number;
  temperature?: number;
  /** Strict structured output. */
  jsonSchema?: JsonSchemaSpec;
  signal?: AbortSignal;
}

export interface CompletionResult {
  text: string;
  model: string;
  usage: CompletionUsage;
}

export interface StreamOptions extends Omit<CompleteOptions, 'jsonSchema' | 'model'> {
  /** Tried in order: falls through on rate limits, outages and retired models. */
  models: string[];
}

export interface StreamHandle {
  /** Text deltas as they arrive. */
  deltas: AsyncIterable<string>;
  /** Resolves after the stream ends. */
  result: Promise<CompletionResult>;
}

export interface LlmClient {
  complete(opts: CompleteOptions): Promise<CompletionResult>;
  /** Starts a streamed completion. Fallback models are tried only before the first token. */
  stream(opts: StreamOptions): Promise<StreamHandle>;
}

export type AiErrorKind = 'rate_limited' | 'unavailable' | 'auth' | 'bad_request' | 'timeout';

/** Normalized provider failure. Callers decide whether to retry, fall back or surface it. */
export class AiError extends Error {
  constructor(
    readonly kind: AiErrorKind,
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'AiError';
  }
}

export interface AiServices {
  embedder: Embedder;
  reranker: Reranker | null;
  /** null when GROQ_API_KEY is not configured: the app runs, but can't answer. */
  llm: LlmClient | null;
}
