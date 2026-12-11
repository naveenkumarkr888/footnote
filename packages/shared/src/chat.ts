import { z } from 'zod';
import type { ApiErrorBody } from './errors';

export const QUESTION_MAX_LENGTH = 4000;

export const createConversationSchema = z.object({
  /** Restrict answers to these documents. Omit or null to search all documents. */
  documentIds: z.array(z.uuid()).max(100).nullish(),
});
export type CreateConversationInput = z.infer<typeof createConversationSchema>;

export const updateConversationSchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    documentIds: z.array(z.uuid()).max(100).nullable().optional(),
  })
  .refine((v) => v.title !== undefined || v.documentIds !== undefined, {
    message: 'Nothing to update',
  });
export type UpdateConversationInput = z.infer<typeof updateConversationSchema>;

export const askSchema = z.object({
  content: z
    .string()
    .trim()
    .min(1, 'Ask a question')
    .max(QUESTION_MAX_LENGTH, `Questions are limited to ${QUESTION_MAX_LENGTH} characters`),
});
export type AskInput = z.infer<typeof askSchema>;

export interface ConversationDTO {
  id: string;
  title: string;
  /** null = all documents. */
  documentIds: string[] | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * - complete:   a user message
 * - answered:   grounded answer with at least one valid citation
 * - not_found:  the documents don't contain the answer (we say so instead of guessing)
 * - unverified: the model answered without citing sources; shown with a warning
 * - info:       a conversational reply that needs no sources (e.g. "hi")
 * - error:      generation failed
 * - stopped:    the user stopped generation
 * - redacted:   a document this answer used was deleted, so the answer was erased
 */
export const MESSAGE_STATUSES = [
  'complete',
  'answered',
  'not_found',
  'unverified',
  'info',
  'error',
  'stopped',
  'redacted',
] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

export interface CitationDTO {
  /** The [n] marker used in the answer text. */
  n: number;
  chunkId: string;
  documentId: string;
  versionId: string;
  versionNumber: number;
  documentTitle: string;
  pageStart: number | null;
  pageEnd: number | null;
  headingPath: string | null;
  /** The exact passage the model was given. */
  text: string;
  /** True when the cited version has since been replaced by a newer upload. */
  superseded: boolean;
}

export interface MessageDTO {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status: MessageStatus;
  citations: CitationDTO[];
  /** Why an answer needs care, e.g. figures that don't appear in the cited passages. */
  notice: string | null;
  createdAt: string;
}

export interface ConversationListResponse {
  conversations: ConversationDTO[];
}

export interface ConversationDetailResponse {
  conversation: ConversationDTO;
  messages: MessageDTO[];
}

export type ChatStage = 'understanding' | 'searching' | 'reading' | 'writing';

/** Server-sent events emitted by POST /conversations/:id/messages. */
export type ChatStreamEvent =
  | { type: 'start'; userMessage: MessageDTO; assistantMessageId: string }
  | { type: 'status'; stage: ChatStage }
  /** Numbered passages given to the model; [n] markers in deltas refer to these. */
  | { type: 'sources'; sources: CitationDTO[] }
  | { type: 'delta'; text: string }
  /** Final, validated message. Replaces everything streamed so far. */
  | { type: 'done'; message: MessageDTO }
  | { type: 'error'; error: ApiErrorBody; message?: MessageDTO };

/** Matches citation markers such as [1], [2, 3] or [4][5]. */
export const CITATION_MARKER_RE = /\[(\d{1,3}(?:\s*,\s*\d{1,3})*)\]/g;

// gpt-oss models often cite with fullwidth lenticular brackets instead (a
// habit from their training format), sometimes with a dagger and a line
// locator after the number. Built from char codes to keep this file ASCII:
// U+3010 and U+3011 are the brackets, U+2020 the dagger.
const OPEN = String.fromCharCode(0x3010);
const CLOSE = String.fromCharCode(0x3011);
const DAGGER = String.fromCharCode(0x2020);
const FULLWIDTH_MARKER_RE = new RegExp(
  `${OPEN}\\s*(\\d{1,3}(?:\\s*,\\s*\\d{1,3})*)\\s*(?:${DAGGER}[^${CLOSE}]*)?${CLOSE}`,
  'g',
);

/** Rewrite other citation bracket styles as [n], the only form the rest of the app reads. */
export function normalizeCitationMarkers(text: string): string {
  return text.replace(FULLWIDTH_MARKER_RE, '[$1]');
}
