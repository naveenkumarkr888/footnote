import mammoth from 'mammoth';
import { DomUtils, parseDocument } from 'htmlparser2';
import type { ChildNode, Element } from 'domhandler';
import type { Block, ParsedDocument } from './types';
import { UnprocessableDocumentError } from './types';
import { squash } from './normalize';

/**
 * Word documents: mammoth converts the semantic structure (headings, lists,
 * tables) to HTML, which we walk into blocks. Images are dropped (no OCR).
 * DOCX has no fixed pages, so citations point at section headings instead.
 */
export async function parseDocx(buffer: Buffer): Promise<ParsedDocument> {
  let html: string;
  try {
    const result = await mammoth.convertToHtml(
      { buffer },
      { convertImage: mammoth.images.imgElement(async () => ({ src: '' })) },
    );
    html = result.value;
  } catch {
    throw new UnprocessableDocumentError(
      "This Word file couldn't be read. It may be damaged or password-protected. (Old .doc files must be saved as .docx first.)",
    );
  }
  const blocks: Block[] = [];
  walk(parseDocument(html).children, blocks, 0);
  return { fileType: 'docx', blocks, pageCount: null, warnings: [] };
}

const isTag = (n: ChildNode): n is Element => n.type === 'tag';
const text = (n: ChildNode | ChildNode[]) => squash(DomUtils.textContent(n));

function walk(nodes: ChildNode[], blocks: Block[], depth: number): void {
  for (const node of nodes) {
    if (!isTag(node)) {
      const t = text(node);
      if (t) blocks.push({ kind: 'paragraph', text: t, page: null });
      continue;
    }
    const name = node.name.toLowerCase();
    if (/^h[1-6]$/.test(name)) {
      const t = text(node);
      if (t) blocks.push({ kind: 'heading', text: t, level: Number(name[1]), page: null });
    } else if (name === 'p') {
      const t = text(node);
      if (t) blocks.push({ kind: 'paragraph', text: t, page: null });
    } else if (name === 'ul' || name === 'ol') {
      walkList(node, blocks, depth);
    } else if (name === 'table') {
      const rows = tableRows(node);
      if (rows.length > 0) blocks.push({ kind: 'table', rows, page: null });
    } else {
      walk(node.children, blocks, depth);
    }
  }
}

function walkList(list: Element, blocks: Block[], depth: number): void {
  const ordered = list.name.toLowerCase() === 'ol';
  let index = 0;
  for (const child of list.children) {
    if (!isTag(child) || child.name.toLowerCase() !== 'li') continue;
    index++;
    const own = child.children.filter((c) => !(isTag(c) && ['ul', 'ol'].includes(c.name.toLowerCase())));
    const t = text(own);
    if (t) {
      const marker = ordered ? `${index}.` : '-';
      blocks.push({ kind: 'list-item', text: `${'  '.repeat(depth)}${marker} ${t}`, page: null });
    }
    for (const nested of child.children) {
      if (isTag(nested) && ['ul', 'ol'].includes(nested.name.toLowerCase())) walkList(nested, blocks, depth + 1);
    }
  }
}

function tableRows(table: Element): string[][] {
  const rows: string[][] = [];
  const collect = (el: Element) => {
    for (const child of el.children) {
      if (!isTag(child)) continue;
      const name = child.name.toLowerCase();
      if (name === 'tr') {
        const cells = child.children
          .filter((c): c is Element => isTag(c) && ['td', 'th'].includes(c.name.toLowerCase()))
          .map((c) => text(c));
        if (cells.some(Boolean)) rows.push(cells);
      } else if (name === 'thead' || name === 'tbody' || name === 'tfoot') {
        collect(child);
      }
    }
  };
  collect(table);
  return rows;
}
