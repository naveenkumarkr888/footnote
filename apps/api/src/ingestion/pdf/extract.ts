import path from 'node:path';
import { createRequire } from 'node:module';
import {
  getDocument,
  InvalidPDFException,
  PasswordException,
  Util,
} from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PItem, PPage } from './layout';
import { UnprocessableDocumentError } from '../types';

const require = createRequire(import.meta.url);
const pdfjsRoot = path.dirname(require.resolve('pdfjs-dist/package.json'));
// pdf.js requires a trailing "/" and, in Node, hands the string to fs.readFile,
// which accepts forward slashes on every platform (including Windows).
const asDirUrl = (p: string) => `${p.split(path.sep).join('/')}/`;
const STANDARD_FONTS = asDirUrl(path.join(pdfjsRoot, 'standard_fonts'));
const CMAPS = asDirUrl(path.join(pdfjsRoot, 'cmaps'));

const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Extract positioned text from every page. Coordinates are mapped through
 * the page viewport, so rotated (landscape) pages come out upright.
 */
export async function extractPdfPages(
  data: Buffer,
  opts: { maxPages: number; onProgress?: (fraction: number) => void | Promise<void> },
): Promise<PPage[]> {
  const loadingTask = getDocument({
    // Copy: pdf.js may transfer (detach) the buffer it is given.
    data: new Uint8Array(data),
    // Untrusted input. pdf.js v6 no longer compiles font programs with eval
    // (the CVE-2024-4367 vector, formerly `isEvalSupported`), and we never render.
    disableFontFace: true,
    enableXfa: false,
    useSystemFonts: false,
    standardFontDataUrl: STANDARD_FONTS,
    cMapUrl: CMAPS,
    cMapPacked: true,
    stopAtErrors: false,
    verbosity: 0,
  });

  let pdf;
  try {
    pdf = await loadingTask.promise;
  } catch (err) {
    await loadingTask.destroy().catch(() => {});
    const name = (err as { name?: string })?.name;
    if (err instanceof PasswordException || name === 'PasswordException') {
      throw new UnprocessableDocumentError(
        'This PDF is password-protected. Remove the password and upload it again.',
      );
    }
    if (err instanceof InvalidPDFException || name === 'InvalidPDFException') {
      throw new UnprocessableDocumentError("This file couldn't be read as a PDF. It may be damaged.");
    }
    throw new UnprocessableDocumentError("This PDF couldn't be opened. It may be damaged or use an unsupported feature.");
  }

  try {
    if (pdf.numPages > opts.maxPages) {
      throw new UnprocessableDocumentError(
        `This PDF has ${pdf.numPages} pages, which is more than the ${opts.maxPages}-page limit. Split it into smaller files.`,
      );
    }
    const pages: PPage[] = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const items: PItem[] = [];
      const offAxisText: string[] = [];
      for (const raw of content.items) {
        if (!('str' in raw) || !raw.str) continue;
        const tx = Util.transform(viewport.transform, raw.transform) as number[];
        const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = tx;
        const size = Math.hypot(c, d);
        const horizontal = a > 0 && Math.abs(b) <= Math.abs(a) * 0.2;
        if (!horizontal) {
          if (raw.str.trim()) offAxisText.push(raw.str);
          continue;
        }
        items.push({ text: raw.str, x: e, y: f, w: raw.width, size });
      }
      pages.push({ number: n, width: viewport.width, height: viewport.height, items, offAxisText });
      page.cleanup();
      if (n % 5 === 0 || n === pdf.numPages) {
        await opts.onProgress?.(n / pdf.numPages);
        await yieldToEventLoop();
      }
    }
    return pages;
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
}
