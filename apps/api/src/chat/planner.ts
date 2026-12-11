import { z } from 'zod';
import type { AppContext } from '../context';
import { buildPlannerMessages, PLANNER_SCHEMA } from '../ai/prompts';

export type QueryType = 'lookup' | 'overview' | 'chitchat';

export interface QueryPlan {
  type: QueryType;
  /** Standalone search query (follow-ups rewritten to make sense on their own). */
  query: string;
  via: 'rules' | 'model' | 'fallback';
}

const planSchema = z.object({
  type: z.enum(['lookup', 'overview', 'chitchat']),
  query: z.string(),
});

const GREETING_RE = /^(?:hi|hello|hey|hiya|howdy|good (?:morning|afternoon|evening))(?: there)?[\s!.,:)]*$/i;
const THANKS_RE =
  /^(?:thanks|thank you|thx|ty|cheers|ok|okay|got it|great|perfect|awesome|cool|nice)(?: so much| very much| a lot)?[\s!.,:)]*$/i;

/** Only unmistakable pleasantries count as small talk; anything else is treated as a question. */
export function chitchatKind(text: string): 'greeting' | 'thanks' | null {
  const t = text.trim();
  if (GREETING_RE.test(t)) return 'greeting';
  if (THANKS_RE.test(t)) return 'thanks';
  return null;
}

const OVERVIEW_RE =
  /\b(?:summari[sz]e|summary|overview|tl;?dr|gist|key (?:points|takeaways)|main points)\b|\bwhat(?:'s| is| are) (?:this|that|these|the|my) (?:documents?|docs?|files?|pdfs?|reports?|contracts?|agreements?|papers?) about\b|\bwhat (?:documents|files) do i have\b/i;

export function looksLikeOverview(text: string): boolean {
  return OVERVIEW_RE.test(text);
}

/**
 * Decide how to handle a message. First questions are classified with rules
 * (no model call); follow-ups go to a small model that rewrites them into a
 * standalone query ("and the second one?" -> an explicit question). If the
 * planner fails we degrade to the raw question instead of failing the answer.
 */
export async function planQuery(
  ctx: AppContext,
  input: {
    question: string;
    history: { question: string; answer: string }[];
    documentTitles: string[];
    signal?: AbortSignal;
  },
): Promise<QueryPlan> {
  const question = input.question.trim();
  if (chitchatKind(question)) return { type: 'chitchat', query: question, via: 'rules' };
  const ruleType: QueryType = looksLikeOverview(question) ? 'overview' : 'lookup';
  if (input.history.length === 0 || !ctx.ai.llm) return { type: ruleType, query: question, via: 'rules' };

  try {
    const result = await ctx.ai.llm.complete({
      model: ctx.config.GROQ_UTILITY_MODEL,
      messages: buildPlannerMessages({ ...input, question }),
      maxTokens: 600,
      temperature: 0,
      jsonSchema: PLANNER_SCHEMA,
      signal: input.signal,
    });
    const plan = planSchema.parse(JSON.parse(result.text));
    const query = plan.query.trim().slice(0, 1000) || question;
    // The planner routes and rewrites; it never gets to dismiss a real question as small talk.
    const type = plan.type === 'chitchat' && question.length > 40 ? 'lookup' : plan.type;
    return { type, query, via: 'model' };
  } catch (err) {
    if (input.signal?.aborted) throw err;
    ctx.logger.warn({ err }, 'query planner failed; searching with the raw question');
    const previous = input.history[input.history.length - 1]?.question;
    return { type: ruleType, query: previous ? `${previous}\n${question}` : question, via: 'fallback' };
  }
}

export function chitchatReply(question: string): string {
  return chitchatKind(question) === 'thanks'
    ? "You're welcome. Ask me anything else about your documents."
    : "Hi! Ask me anything about your documents. I'll answer from them and show the passages each answer comes from.";
}
