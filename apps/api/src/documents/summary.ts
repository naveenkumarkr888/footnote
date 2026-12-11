import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { DocumentOverview } from '@footnote/shared';
import type { AppContext } from '../context';
import { chunks, documents, documentVersions } from '../db/schema';
import { buildSummaryMessages, SUMMARY_SCHEMA } from '../ai/prompts';
import { estimateTokens } from '../ingestion/normalize';
import { pageLabel } from '../ai/prompts';

const overviewSchema = z.object({
  documentType: z.string().trim().min(1).max(120),
  summary: z.string().trim().min(1).max(1500),
  keyPoints: z.array(z.string().trim().min(1).max(400)).max(8),
  suggestedQuestions: z.array(z.string().trim().min(1).max(200)).max(6),
});

const EXCERPT_BUDGET_TOKENS = 3000;

/**
 * "Half my documents were written by other people": generate a short overview
 * and suggested questions once per version, from a sample of its chunks (the
 * opening, then evenly spaced passages) that fits a small token budget.
 */
export async function summarizeVersion(ctx: AppContext, versionId: string): Promise<void> {
  const [v] = await ctx.db
    .select({
      id: documentVersions.id,
      pageCount: documentVersions.pageCount,
      title: documents.title,
      currentVersionId: documents.currentVersionId,
      status: documentVersions.status,
    })
    .from(documentVersions)
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .where(eq(documentVersions.id, versionId))
    .limit(1);
  if (!v || v.status !== 'ready' || v.currentVersionId !== versionId) return; // replaced or deleted meanwhile

  if (!ctx.ai.llm) {
    await setSummary(ctx, versionId, { summaryStatus: 'skipped' });
    return;
  }

  const rows = await ctx.db
    .select({
      content: chunks.content,
      headingPath: chunks.headingPath,
      pageStart: chunks.pageStart,
      pageEnd: chunks.pageEnd,
    })
    .from(chunks)
    .where(eq(chunks.versionId, versionId))
    .orderBy(asc(chunks.chunkIndex));
  if (rows.length === 0) {
    await setSummary(ctx, versionId, { summaryStatus: 'skipped' });
    return;
  }

  const outline = [...new Set(rows.map((r) => r.headingPath).filter((h): h is string => Boolean(h)))].slice(0, 40);
  const excerpts = sampleExcerpts(rows, EXCERPT_BUDGET_TOKENS);
  const result = await ctx.ai.llm.complete({
    model: ctx.config.GROQ_UTILITY_MODEL,
    messages: buildSummaryMessages({ title: v.title, pageCount: v.pageCount, outline, excerpts }),
    maxTokens: 1500,
    temperature: 0.2,
    jsonSchema: SUMMARY_SCHEMA,
  });
  const overview: DocumentOverview = overviewSchema.parse(JSON.parse(result.text));
  await setSummary(ctx, versionId, { summaryStatus: 'ready', overview });
}

export function sampleExcerpts(
  rows: { content: string; pageStart: number | null; pageEnd: number | null }[],
  budget: number,
): { label: string; text: string }[] {
  const label = (r: (typeof rows)[number], i: number) => {
    const pages = pageLabel(r.pageStart, r.pageEnd);
    return pages ? `page ${pages}` : `part ${i + 1}`;
  };
  const clip = (t: string) => (t.length > 1400 ? `${t.slice(0, 1400)}...` : t);
  const picked = new Set<number>();
  const order: number[] = [];
  for (let i = 0; i < Math.min(3, rows.length); i++) order.push(i);
  const remaining = rows.length - order.length;
  const slots = Math.min(remaining, 12);
  for (let k = 1; k <= slots; k++) order.push(Math.min(rows.length - 1, 3 + Math.floor((k * remaining) / (slots + 1))));
  let used = 0;
  const out: { label: string; text: string; index: number }[] = [];
  for (const i of order) {
    if (picked.has(i)) continue;
    const text = clip(rows[i]!.content);
    const cost = estimateTokens(text);
    if (used + cost > budget && out.length > 0) continue;
    picked.add(i);
    used += cost;
    out.push({ label: label(rows[i]!, i), text, index: i });
  }
  return out.sort((a, b) => a.index - b.index).map(({ label: l, text }) => ({ label: l, text }));
}

export async function setSummary(
  ctx: AppContext,
  versionId: string,
  values: { summaryStatus: 'ready' | 'failed' | 'skipped'; overview?: DocumentOverview },
): Promise<void> {
  await ctx.db
    .update(documentVersions)
    .set(values)
    .where(and(eq(documentVersions.id, versionId), eq(documentVersions.status, 'ready')));
}
