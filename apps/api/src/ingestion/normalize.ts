const LIGATURES: Record<string, string> = {
  '\uFB00': 'ff',
  '\uFB01': 'fi',
  '\uFB02': 'fl',
  '\uFB03': 'ffi',
  '\uFB04': 'ffl',
  '\uFB05': 'st',
  '\uFB06': 'st',
};

/**
 * Clean extracted text without changing its meaning: expand typographic
 * ligatures, turn exotic spaces into plain spaces, drop soft hyphens,
 * zero-width characters and control codes, and collapse runs of spaces.
 */
export function cleanText(input: string): string {
  return (
    input
      .replace(/[\uFB00-\uFB06]/g, (c) => LIGATURES[c] ?? c)
      .replace(/[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g, ' ')
      .replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, '')
      // eslint-disable-next-line no-control-regex -- stripping control codes is the point
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .replace(/[ \t]+/g, ' ')
  );
}

/** Trim and collapse all whitespace, including newlines, into single spaces. */
export function squash(input: string): string {
  return cleanText(input).replace(/\s+/g, ' ').trim();
}

/**
 * Rough token estimate for budgeting (~3.5 chars per token for English prose,
 * conservative for tables and numbers). Exactness doesn't matter: the
 * embedder truncates at its own limit, and budgets leave headroom.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.5);
}

/** Escape characters that would break a Markdown table cell. */
export function escapeCell(cell: string): string {
  return squash(cell).replace(/\|/g, '\\|');
}

export function renderTable(rows: string[][]): string {
  if (rows.length === 0) return '';
  const width = Math.max(...rows.map((r) => r.length));
  const pad = (r: string[]) => Array.from({ length: width }, (_, i) => escapeCell(r[i] ?? ''));
  const [header, ...body] = rows;
  const lines = [
    `| ${pad(header!).join(' | ')} |`,
    `| ${Array.from({ length: width }, () => '---').join(' | ')} |`,
    ...body.map((r) => `| ${pad(r).join(' | ')} |`),
  ];
  return lines.join('\n');
}
