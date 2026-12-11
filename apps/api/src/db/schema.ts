import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';
import type { DocumentOverview } from '@footnote/shared';

/**
 * Tenancy model: every row that holds user content carries `user_id`.
 * Application queries always filter by it, and Postgres row-level security
 * (see the `rls` migration) enforces it again for the `footnote_tenant` role
 * that request handlers run as. A missed WHERE clause returns nothing rather
 * than another user's data.
 */

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

const tsvector = customType<{ data: string }>({
  dataType: () => 'tsvector',
});

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();

export const versionStatus = pgEnum('version_status', [
  'queued',
  'processing',
  'ready',
  'failed',
  'superseded',
]);
export const summaryStatus = pgEnum('summary_status', ['pending', 'ready', 'failed', 'skipped']);
export const messageRole = pgEnum('message_role', ['user', 'assistant']);
export const messageStatus = pgEnum('message_status', [
  'complete',
  'answered',
  'not_found',
  'unverified',
  'info',
  'error',
  'stopped',
  'redacted',
]);
export const jobType = pgEnum('job_type', ['ingest', 'summarize']);
export const jobStatus = pgEnum('job_status', ['queued', 'running', 'done', 'failed']);

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Stored lower-cased; uniqueness is case-insensitive by construction. */
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  name: text('name'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const sessions = pgTable(
  'sessions',
  {
    /** SHA-256 of the session token. The raw token only ever lives in the user's cookie. */
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull().defaultNow(),
    userAgent: text('user_agent'),
  },
  (t) => [index('sessions_user_id_idx').on(t.userId), index('sessions_expires_at_idx').on(t.expiresAt)],
);

export const documents = pgTable(
  'documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    fileType: text('file_type').notNull(),
    /**
     * The only version that retrieval may read from. Swapped atomically, in the
     * same transaction that purges the previous version's chunks.
     */
    currentVersionId: uuid('current_version_id').references(
      (): AnyPgColumn => documentVersions.id,
      { onDelete: 'set null' },
    ),
    latestVersionNumber: integer('latest_version_number').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('documents_user_id_idx').on(t.userId, t.updatedAt),
    // Titles are unique per user, ignoring case: uploads use the title to detect "new version of X?".
    uniqueIndex('documents_user_title_uq').on(t.userId, sql`lower(title)`),
  ],
);

export const documentVersions = pgTable(
  'document_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    versionNumber: integer('version_number').notNull(),
    filename: text('filename').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    sha256: text('sha256').notNull(),
    status: versionStatus('status').notNull().default('queued'),
    progress: integer('progress').notNull().default(0),
    error: text('error'),
    pageCount: integer('page_count'),
    chunkCount: integer('chunk_count'),
    warnings: jsonb('warnings').$type<string[]>().notNull().default([]),
    summaryStatus: summaryStatus('summary_status').notNull().default('pending'),
    overview: jsonb('overview').$type<DocumentOverview>(),
    processingStartedAt: timestamp('processing_started_at', { withTimezone: true }),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('document_versions_doc_version_uq').on(t.documentId, t.versionNumber),
    index('document_versions_user_sha_idx').on(t.userId, t.sha256),
  ],
);

/** Original uploads. Kept in Postgres so deleting a document removes the file in the same transaction. */
export const documentFiles = pgTable('document_files', {
  versionId: uuid('version_id')
    .primaryKey()
    .references(() => documentVersions.id, { onDelete: 'cascade' }),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  data: bytea('data').notNull(),
  createdAt: createdAt(),
});

export const chunks = pgTable(
  'chunks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    versionId: uuid('version_id')
      .notNull()
      .references(() => documentVersions.id, { onDelete: 'cascade' }),
    chunkIndex: integer('chunk_index').notNull(),
    content: text('content').notNull(),
    headingPath: text('heading_path'),
    pageStart: integer('page_start'),
    pageEnd: integer('page_end'),
    tokenCount: integer('token_count').notNull(),
    embedding: vector('embedding', { dimensions: 384 }).notNull(),
    tsv: tsvector('tsv')
      .notNull()
      .generatedAlwaysAs(
        sql`to_tsvector('english', coalesce(heading_path, '') || ' ' || content)`,
      ),
  },
  (t) => [
    index('chunks_version_id_idx').on(t.versionId, t.chunkIndex),
    index('chunks_user_id_idx').on(t.userId),
    index('chunks_tsv_idx').using('gin', t.tsv),
  ],
);

export const conversations = pgTable(
  'conversations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull().default('New chat'),
    /** null = search all of the user's documents. */
    documentIds: uuid('document_ids').array(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('conversations_user_updated_idx').on(t.userId, t.updatedAt)],
);

export interface StoredCitation {
  n: number;
  chunkId: string;
  documentId: string;
  versionId: string;
  versionNumber: number;
  documentTitle: string;
  pageStart: number | null;
  pageEnd: number | null;
  headingPath: string | null;
  text: string;
}

export interface MessageMeta {
  model?: string;
  latencyMs?: number;
  promptTokens?: number;
  completionTokens?: number;
  searchedDocumentCount?: number;
  queryType?: string;
  /** The user message this answers (pairs turns even if two questions overlap). */
  replyTo?: string;
  /** User-facing caveat shown with the answer. */
  notice?: string;
}

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: messageRole('role').notNull(),
    content: text('content').notNull(),
    status: messageStatus('status').notNull(),
    citations: jsonb('citations').$type<StoredCitation[]>().notNull().default([]),
    meta: jsonb('meta').$type<MessageMeta>().notNull().default({}),
    createdAt: createdAt(),
    redactedAt: timestamp('redacted_at', { withTimezone: true }),
  },
  (t) => [index('messages_conversation_idx').on(t.conversationId, t.createdAt)],
);

/**
 * Which documents were in the model's context for an answer (cited or not).
 * Deleting a document redacts every answer listed here, so nothing derived
 * from a deleted document survives in chat history.
 */
export const messageSources = pgTable(
  'message_sources',
  {
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.messageId, t.documentId] }),
    index('message_sources_document_idx').on(t.documentId),
  ],
);

/** Durable background jobs (ingestion, summaries), claimed with FOR UPDATE SKIP LOCKED. */
export const jobs = pgTable(
  'jobs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Deleting a version (or its document) cancels its pending jobs via cascade. */
    versionId: uuid('version_id')
      .notNull()
      .references(() => documentVersions.id, { onDelete: 'cascade' }),
    type: jobType('type').notNull(),
    status: jobStatus('status').notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    runAt: timestamp('run_at', { withTimezone: true }).notNull().defaultNow(),
    lockedBy: text('locked_by'),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    lastError: text('last_error'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('jobs_claim_idx').on(t.status, t.runAt),
    index('jobs_version_idx').on(t.versionId),
  ],
);

export type UserRow = typeof users.$inferSelect;
export type DocumentRow = typeof documents.$inferSelect;
export type DocumentVersionRow = typeof documentVersions.$inferSelect;
export type ChunkRow = typeof chunks.$inferSelect;
export type ConversationRow = typeof conversations.$inferSelect;
export type MessageRow = typeof messages.$inferSelect;
export type JobRow = typeof jobs.$inferSelect;
