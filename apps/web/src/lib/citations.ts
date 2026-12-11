import { normalizeCitationMarkers } from '@footnote/shared';

/**
 * Turn [n] citation markers into Markdown links with a private "#cite-n"
 * target, which the Markdown renderer draws as citation chips. Only numbers
 * that point at a known source become chips; anything else stays as text.
 * Markers inside inline code or code blocks are left alone. Other bracket
 * styles a model may stream (such as fullwidth brackets) are read as [n].
 */
export function linkCitations(markdown: string, validNumbers: Set<number>): string {
  const parts = normalizeCitationMarkers(markdown).split(/(```[\s\S]*?```|`[^`\n]*`)/g);
  return parts
    .map((part, i) => {
      if (i % 2 === 1) return part; // code
      return part.replace(/\[(\d{1,3}(?:\s*,\s*\d{1,3})*)\](?!\()/g, (match, list: string) => {
        const numbers = list.split(',').map((n) => Number.parseInt(n.trim(), 10));
        if (!numbers.every((n) => validNumbers.has(n))) return match;
        return numbers.map((n) => `[${n}](#cite-${n})`).join('');
      });
    })
    .join('');
}

export function citationNumber(href: string | undefined): number | null {
  const m = /^#cite-(\d{1,3})$/.exec(href ?? '');
  return m ? Number(m[1]) : null;
}

export function pagesLabel(start: number | null, end: number | null): string | null {
  if (start === null) return null;
  return end !== null && end !== start ? `pp. ${start}-${end}` : `p. ${start}`;
}
