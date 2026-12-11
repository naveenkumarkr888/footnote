import { CITATION_MARKER_RE, normalizeCitationMarkers } from '@footnote/shared';
import { NO_ANSWER_SENTINEL } from '../ai/prompts';

/**
 * Post-generation checks. The model is told to cite every claim and to say
 * NO_ANSWER when the sources don't cover the question; these functions
 * enforce that contract on what it actually wrote.
 */

/**
 * Holds back the start of a streamed answer until it is clear whether it is
 * the NO_ANSWER sentinel, so the user never sees a flash of "NO_ANS...".
 */
export class SentinelGate {
  private buffer = '';
  private decided = false;
  private suppressed = false;

  constructor(
    private readonly emit: (text: string) => void,
    private readonly sentinel = NO_ANSWER_SENTINEL,
  ) {}

  push(text: string): void {
    if (this.decided) {
      if (!this.suppressed) this.emit(text);
      return;
    }
    this.buffer += text;
    const head = this.buffer.trimStart();
    if (head.length === 0) return;
    const probe = head.slice(0, this.sentinel.length);
    if (this.sentinel.startsWith(probe)) {
      if (head.length >= this.sentinel.length) {
        this.decided = true;
        this.suppressed = true;
      }
      return; // still could be the sentinel
    }
    this.decided = true;
    this.emit(this.buffer);
    this.buffer = '';
  }

  /** True if the answer was (or began with) the sentinel. */
  get isSentinel(): boolean {
    return this.suppressed || (!this.decided && this.buffer.trim().length > 0);
  }
}

export interface CitationCleanup {
  text: string;
  /** Valid source numbers, in order of first appearance. */
  cited: number[];
}

/**
 * Keep only markers that point at a real source; "[1, 3]" becomes "[1][3]".
 * Other bracket styles some models use are rewritten as [n] first.
 */
export function cleanCitations(text: string, sourceCount: number): CitationCleanup {
  const cited: number[] = [];
  const marker = new RegExp(`(\\s*)${CITATION_MARKER_RE.source}`, 'g');
  const cleaned = normalizeCitationMarkers(text).replace(marker, (_match, space: string, list: string) => {
    const valid = list
      .split(',')
      .map((n) => Number.parseInt(n.trim(), 10))
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= sourceCount);
    if (valid.length === 0) return '';
    for (const n of valid) if (!cited.includes(n)) cited.push(n);
    return `${space}${[...new Set(valid)].map((n) => `[${n}]`).join('')}`;
  });
  return { text: cleaned, cited };
}

export function stripCitations(text: string): string {
  return normalizeCitationMarkers(text).replace(new RegExp(`\\s*${CITATION_MARKER_RE.source}`, 'g'), '');
}

/**
 * Multi-digit figures in a text (amounts, dates, percentages), keyed by their
 * digits so "1,200" and "1200" compare equal. Single digits are skipped: they
 * are mostly counts and list numbering, not facts taken from a document.
 */
export function figuresIn(text: string): Map<string, string> {
  const out = new Map<string, string>();
  const withoutLists = text.replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, ' ');
  for (const m of withoutLists.matchAll(/\d[\d,.]*\d|\d/g)) {
    const digits = m[0].replace(/\D/g, '');
    if (digits.length >= 2 && !out.has(digits)) out.set(digits, m[0]);
  }
  return out;
}

const ABSTENTION_RE =
  /\b(?:do(?:es)? not|don't|doesn't|cannot|can't|could not|couldn't)\s+(?:contain|mention|include|provide|specify|say|state|cover|address|find|answer)\b|\bnot (?:mentioned|specified|stated|covered|included|provided|addressed)\b|\bno (?:information|mention|details?|reference)\b/i;

export interface Verdict {
  status: 'answered' | 'not_found' | 'unverified';
  /** Cleaned answer text (empty when the model returned the sentinel). */
  content: string;
  cited: number[];
  notice: string | null;
}

/**
 * Classify a finished answer:
 * - NO_ANSWER (or nothing)                      -> not_found
 * - no valid citation, phrased as "not covered" -> not_found, keeping the model's wording
 * - no valid citation otherwise                 -> unverified (shown with a warning)
 * - figures absent from the cited passages      -> unverified, naming the figures
 * - otherwise                                   -> answered
 */
export function verifyAnswer(raw: string, sources: { n: number; text: string }[], question: string): Verdict {
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed.startsWith(NO_ANSWER_SENTINEL)) {
    return { status: 'not_found', content: '', cited: [], notice: null };
  }
  const withoutSentinel = trimmed.split(NO_ANSWER_SENTINEL).join('').trim();
  const { text, cited } = cleanCitations(withoutSentinel, sources.length);

  if (cited.length === 0) {
    if (text.length < 500 && ABSTENTION_RE.test(text)) {
      return { status: 'not_found', content: text, cited, notice: null };
    }
    return {
      status: 'unverified',
      content: text,
      cited,
      notice:
        "This answer doesn't cite any passage from your documents, so it can't be checked. Don't rely on it without verifying.",
    };
  }

  const allowed = new Set<string>([...figuresIn(question).keys()]);
  for (const s of sources) if (cited.includes(s.n)) for (const d of figuresIn(s.text).keys()) allowed.add(d);
  const unsupported = [...figuresIn(stripCitations(text)).entries()]
    .filter(([digits]) => !allowed.has(digits))
    .map(([, shown]) => shown);
  if (unsupported.length > 0) {
    const list = unsupported.slice(0, 5).join(', ');
    return {
      status: 'unverified',
      content: text,
      cited,
      notice: `Check this answer: ${unsupported.length === 1 ? 'the figure' : 'these figures'} ${list} ${unsupported.length === 1 ? "doesn't" : "don't"} appear in the cited passages.`,
    };
  }
  return { status: 'answered', content: text, cited, notice: null };
}
