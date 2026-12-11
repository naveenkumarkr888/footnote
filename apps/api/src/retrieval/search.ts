import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Tx } from '../db/client';
import type { Reranker } from '../ai/types';
import { documents, documentVersions } from '../db/schema';

/**
 * Retrieval only ever reads the current version of each document: every
 * query joins on documents.current_version_id, in the same statement, so a
 * version swap committing mid-request can't mix old and new text.
 */

export interface ScopeDocument {
  id: string;
  title: string;
  versionId: string;
  versionNumber: number;
  chunkCount: number;
  updatedAt: Date;
}

export interface Library {
  /** Documents in scope with a ready version: what questions can draw on. */
  ready: ScopeDocument[];
  /** Documents in scope, in any state. */
  inScopeCount: number;
  /** Documents in scope still processing their first version. */
  processingCount: number;
  /** All of the user's documents, ignoring scope. */
  totalCount: number;
}

export async function loadLibrary(tx: Tx, userId: string, scope: string[] | null): Promise<Library> {
  const rows = await tx
    .select({
      id: documents.id,
      title: documents.title,
      updatedAt: documents.updatedAt,
      versionId: documents.currentVersionId,
      versionNumber: documentVersions.versionNumber,
      chunkCount: documentVersions.chunkCount,
    })
    .from(documents)
    .leftJoin(documentVersions, eq(documentVersions.id, documents.currentVersionId))
    .where(eq(documents.userId, userId));
  const inFlight = await tx
    .selectDistinct({ documentId: documentVersions.documentId })
    .from(documentVersions)
    .where(and(eq(documentVersions.userId, userId), inArray(documentVersions.status, ['queued', 'processing'])));
  const inFlightIds = new Set(inFlight.map((r) => r.documentId));
  const scoped = scope ? rows.filter((r) => scope.includes(r.id)) : rows;

  const ready: ScopeDocument[] = [];
  for (const r of scoped) {
    if (r.versionId && r.versionNumber !== null) {
      ready.push({
        id: r.id,
        title: r.title,
        versionId: r.versionId,
        versionNumber: r.versionNumber,
        chunkCount: r.chunkCount ?? 0,
        updatedAt: r.updatedAt,
      });
    }
  }
  return {
    ready,
    inScopeCount: scoped.length,
    processingCount: scoped.filter((r) => !r.versionId && inFlightIds.has(r.id)).length,
    totalCount: rows.length,
  };
}

export interface Passage {
  chunkId: string;
  documentId: string;
  versionId: string;
  versionNumber: number;
  documentTitle: string;
  chunkIndex: number;
  content: string;
  headingPath: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  /** 1-based rank in the vector search, if it was a hit. */
  vectorRank: number | null;
  /** 1-based rank in the full-text search, if it was a hit. */
  lexicalRank: number | null;
  fusedScore: number;
  rerankScore: number | null;
}

interface PassageRow extends Record<string, unknown> {
  chunk_id: string;
  document_id: string;
  version_id: string;
  version_number: number;
  title: string;
  chunk_index: number;
  content: string;
  heading_path: string | null;
  page_start: number | null;
  page_end: number | null;
  vector_rank: number | null;
  lexical_rank: number | null;
}

const toPassage = (r: PassageRow): Passage => ({
  chunkId: r.chunk_id,
  documentId: r.document_id,
  versionId: r.version_id,
  versionNumber: r.version_number,
  documentTitle: r.title,
  chunkIndex: r.chunk_index,
  content: r.content,
  headingPath: r.heading_path,
  pageStart: r.page_start,
  pageEnd: r.page_end,
  vectorRank: r.vector_rank,
  lexicalRank: r.lexical_rank,
  fusedScore: 0,
  rerankScore: null,
});

const vectorLiteral = (v: number[]) => `[${v.map((x) => (Number.isFinite(x) ? x : 0)).join(',')}]`;

/**
 * Hybrid retrieval: exact cosine nearest neighbours plus Postgres full-text
 * search (terms OR-ed, so partial keyword overlap still counts), over the
 * current versions of the documents in scope. Per-user corpora are small, so
 * an exact scan gives perfect recall without approximate-index pitfalls such
 * as filtered HNSW searches returning too few rows.
 */
export async function hybridSearch(
  tx: Tx,
  p: { userId: string; versionIds: string[]; query: string; vector: number[]; limit: number },
): Promise<Passage[]> {
  if (p.versionIds.length === 0) return [];
  const versions = sql.join(
    p.versionIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const vec = vectorLiteral(p.vector);
  const { rows } = await tx.execute<PassageRow>(sql`
    with q as (
      select replace(plainto_tsquery('english', ${p.query})::text, '&', '|')::tsquery as tsq
    ),
    vec as (
      select c.id, row_number() over (order by c.embedding <=> ${vec}::vector) as rnk
        from chunks c
        join documents d on d.current_version_id = c.version_id
       where c.user_id = ${p.userId} and c.version_id in (${versions})
       order by c.embedding <=> ${vec}::vector
       limit ${p.limit}
    ),
    lex as (
      select c.id, row_number() over (order by ts_rank(c.tsv, q.tsq, 1) desc) as rnk
        from chunks c
        join documents d on d.current_version_id = c.version_id
        cross join q
       where c.user_id = ${p.userId} and c.version_id in (${versions}) and c.tsv @@ q.tsq
       order by ts_rank(c.tsv, q.tsq, 1) desc
       limit ${p.limit}
    )
    select c.id as chunk_id, c.document_id, c.version_id, v.version_number, d.title, c.chunk_index,
           c.content, c.heading_path, c.page_start, c.page_end,
           vec.rnk::int as vector_rank, lex.rnk::int as lexical_rank
      from (select id from vec union select id from lex) hits
      join chunks c on c.id = hits.id
      join documents d on d.id = c.document_id and d.current_version_id = c.version_id
      join document_versions v on v.id = c.version_id
      left join vec on vec.id = c.id
      left join lex on lex.id = c.id`);
  return rows.map(toPassage);
}

/** Reciprocal rank fusion (k = 60): robust to the two retrievers' incomparable score scales. */
export function fuse(passages: Passage[], k = 60): Passage[] {
  for (const p of passages) {
    p.fusedScore = (p.vectorRank ? 1 / (k + p.vectorRank) : 0) + (p.lexicalRank ? 1 / (k + p.lexicalRank) : 0);
  }
  return [...passages].sort((a, b) => b.fusedScore - a.fusedScore);
}

export function rerankText(p: Pick<Passage, 'documentTitle' | 'headingPath' | 'content'>): string {
  const context = [p.documentTitle, p.headingPath].filter(Boolean).join(' > ');
  return `${context}\n${p.content}`;
}

/** Re-score candidates with the cross-encoder, which reads query and passage together. */
export async function rerank(reranker: Reranker | null, query: string, passages: Passage[]): Promise<Passage[]> {
  if (!reranker || passages.length === 0) return passages;
  const scores = await reranker.score(query, passages.map(rerankText));
  passages.forEach((p, i) => {
    p.rerankScore = scores[i] ?? Number.NEGATIVE_INFINITY;
  });
  return [...passages].sort(
    (a, b) => (b.rerankScore ?? Number.NEGATIVE_INFINITY) - (a.rerankScore ?? Number.NEGATIVE_INFINITY),
  );
}

/**
 * Cross-encoder logits (ms-marco MiniLM): roughly -2 for a passage that
 * answers the question, -7 for related text, -11 for unrelated text.
 */
export const RERANK_ABSTAIN_BELOW = -9;
export const RERANK_DROP_BELOW = -10;
const MIN_CONTEXT = 3;

export interface ContextSelection {
  passages: Passage[];
  /** Nothing retrieved is plausibly relevant: answer "not found" without asking the model. */
  abstain: boolean;
  topScore: number | null;
}

export function selectContext(ranked: Passage[], opts: { limit: number; reranked: boolean }): ContextSelection {
  if (ranked.length === 0) return { passages: [], abstain: true, topScore: null };
  if (!opts.reranked) return { passages: ranked.slice(0, opts.limit), abstain: false, topScore: null };
  const top = ranked[0]!.rerankScore ?? Number.NEGATIVE_INFINITY;
  // Only skip the model when both signals agree: the cross-encoder finds nothing
  // relevant and no passage shares a single keyword with the question.
  const abstain = top < RERANK_ABSTAIN_BELOW && !ranked.some((p) => p.lexicalRank !== null);
  const passages = ranked
    .filter((p, i) => i < MIN_CONTEXT || (p.rerankScore ?? Number.NEGATIVE_INFINITY) >= RERANK_DROP_BELOW)
    .slice(0, opts.limit);
  return { passages, abstain, topScore: top };
}

/** n chunk indexes spread evenly through a document, starting at the opening. */
export function sampleIndexes(count: number, n: number): number[] {
  if (count <= 0 || n <= 0) return [];
  if (count <= n) return Array.from({ length: count }, (_, i) => i);
  return [...new Set(Array.from({ length: n }, (_, k) => Math.floor((k * count) / n)))];
}

/** Passages spread across whole documents, for "summarize this"-type questions. */
export async function samplePassages(
  tx: Tx,
  userId: string,
  docs: ScopeDocument[],
  perDocument: number,
): Promise<Passage[]> {
  const pairs = docs.flatMap((d) =>
    sampleIndexes(d.chunkCount, perDocument).map((index) => sql`(${d.versionId}::uuid, ${index}::int)`),
  );
  if (pairs.length === 0) return [];
  const { rows } = await tx.execute<PassageRow>(sql`
    select c.id as chunk_id, c.document_id, c.version_id, v.version_number, d.title, c.chunk_index,
           c.content, c.heading_path, c.page_start, c.page_end,
           null::int as vector_rank, null::int as lexical_rank
      from chunks c
      join documents d on d.id = c.document_id and d.current_version_id = c.version_id
      join document_versions v on v.id = c.version_id
     where c.user_id = ${userId} and (c.version_id, c.chunk_index) in (${sql.join(pairs, sql`, `)})
     order by d.updated_at desc, c.chunk_index`);
  return rows.map(toPassage);
}
