import { describe, expect, it } from 'vitest';
import { parsePdf } from '../../src/ingestion/pdf';
import { UnprocessableDocumentError, type Block } from '../../src/ingestion/types';
import { drawTable, makePdf, paragraphText } from '../helpers/fixtures';

const opts = { maxPdfPages: 100 };
const tables = (blocks: Block[]) => blocks.filter((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table');
const allText = (blocks: Block[]) =>
  blocks.map((b) => (b.kind === 'table' ? b.rows.map((r) => r.join(' | ')).join('\n') : b.text)).join('\n');

describe('parsePdf', () => {
  it('extracts a table with a right-aligned numeric column as rows and columns', async () => {
    const pdf = await makePdf((doc) => {
      doc.fontSize(18).text('Leave Entitlements', 40, 60);
      doc.fontSize(10).text(paragraphText(0, 2), 40, 95, { width: 500 });
      drawTable(
        doc,
        [
          ['Tenure band', 'Days per year', 'Carry-over days'],
          ['0-2 years', '20', '5'],
          ['3-5 years', '25', '10'],
          ['6+ years', '30', '15'],
        ],
        { x: 40, y: 150, widths: [140, 100, 120], align: ['left', 'right', 'right'] },
      );
    });
    const { blocks } = await parsePdf(pdf, opts);
    const [table] = tables(blocks);
    expect(table).toBeDefined();
    expect(table!.rows).toEqual([
      ['Tenure band', 'Days per year', 'Carry-over days'],
      ['0-2 years', '20', '5'],
      ['3-5 years', '25', '10'],
      ['6+ years', '30', '15'],
    ]);
    expect(blocks.find((b) => b.kind === 'heading')).toMatchObject({ text: 'Leave Entitlements', level: 1 });
  });

  it('merges wrapped cell text into the row it belongs to', async () => {
    const pdf = await makePdf((doc) => {
      drawTable(
        doc,
        [
          ['Code', 'Description', 'Fee'],
          ['A1', 'Standard installation including cabling and on-site configuration of the device', '150'],
          ['B2', 'Annual maintenance', '90'],
        ],
        { x: 40, y: 80, widths: [60, 200, 60] },
      );
    });
    const [table] = tables((await parsePdf(pdf, opts)).blocks);
    expect(table!.rows).toHaveLength(3);
    expect(table!.rows[1]![0]).toBe('A1');
    expect(table!.rows[1]![1]).toContain('Standard installation');
    expect(table!.rows[1]![1]).toContain('configuration of the device');
    expect(table!.rows[1]![2]).toBe('150');
    expect(table!.rows[2]).toEqual(['B2', 'Annual maintenance', '90']);
  });

  it('keeps columns apart when a wrapped header leaves only a narrow gap between them', async () => {
    // Common in financial reports: right-aligned figures under bold headers that wrap onto
    // two lines. "Shipments" and "On-time delivery" end up a few points apart, while every
    // data row shows a wide gap between those two columns.
    const widths = [104, 88, 88, 92];
    const align = ['left', 'right', 'right', 'right'] as const;
    const pdf = await makePdf((doc) => {
      const row = (cells: string[], y: number, font: string) => {
        doc.font(font).fontSize(10);
        let x = 40;
        cells.forEach((cell, i) => {
          doc.text(cell, x + 4, y + 4, { width: widths[i]! - 8, align: align[i] });
          x += widths[i]!;
        });
      };
      row(['Hub', 'Shipments (thousands)', 'On-time delivery', 'Average dwell (hours)'], 80, 'Helvetica-Bold');
      row(['Allentown, PA', '512', '95.8%', '6.1'], 111, 'Helvetica');
      row(['Reno, NV', '391', '92.2%', '8.6'], 131, 'Helvetica');
      row(['Calgary, AB', '315', '94.6%', '6.8'], 151, 'Helvetica');
    });
    const [table] = tables((await parsePdf(pdf, opts)).blocks);
    expect(table!.rows).toEqual([
      ['Hub', 'Shipments (thousands)', 'On-time delivery', 'Average dwell (hours)'],
      ['Allentown, PA', '512', '95.8%', '6.1'],
      ['Reno, NV', '391', '92.2%', '8.6'],
      ['Calgary, AB', '315', '94.6%', '6.8'],
    ]);
  });

  it('detects subheadings only slightly larger than the body text', async () => {
    const pdf = await makePdf((doc) => {
      doc.font('Helvetica-Bold').fontSize(30).text('Annual Report', 40, 40);
      doc.fontSize(20).text('Larkspur Freight', 40, 80);
      doc.fontSize(18).text('Financial results', 40, 130);
      doc.fontSize(12.5).text('Revenue by region', 40, 165);
      doc.font('Helvetica').fontSize(11).text(paragraphText(0, 3), 40, 185, { width: 500 });
      doc.font('Helvetica-Bold').fontSize(12.5).text('Costs and profit', 40, 260);
      doc.font('Helvetica').fontSize(11).text(paragraphText(3, 3), 40, 280, { width: 500 });
    });
    const { blocks } = await parsePdf(pdf, opts);
    expect(blocks.filter((b) => b.kind === 'heading').map((b) => b.text)).toEqual([
      'Annual Report',
      'Larkspur Freight',
      'Financial results',
      'Revenue by region',
      'Costs and profit',
    ]);
    expect(allText(blocks)).not.toMatch(/Revenue by region The supplier/);
  });

  it('reads a paragraph set in slightly larger type as a paragraph, not a heading', async () => {
    const intro =
      'Regional freight across the eastern, central and western United States and western Canada, with five hubs.';
    const pdf = await makePdf((doc) => {
      doc.font('Helvetica-Bold').fontSize(20).text('Larkspur Freight', 40, 40);
      doc.font('Helvetica').fontSize(12).text(intro, 40, 80, { width: 300 });
      doc.fontSize(11).text(paragraphText(0, 4), 40, 140, { width: 500 });
      doc.font('Helvetica-Bold').fontSize(12).text('Costs and profit', 40, 230);
      doc.font('Helvetica').fontSize(11).text(paragraphText(2, 4), 40, 250, { width: 500 });
    });
    const { blocks } = await parsePdf(pdf, opts);
    expect(blocks.filter((b) => b.kind === 'heading').map((b) => b.text)).toEqual([
      'Larkspur Freight',
      'Costs and profit',
    ]);
    expect(blocks).toContainEqual(expect.objectContaining({ kind: 'paragraph', text: intro }));
  });

  it('removes running headers, footers and page numbers', async () => {
    const pdf = await makePdf((doc) => {
      for (let p = 1; p <= 4; p++) {
        if (p > 1) doc.addPage();
        doc.fontSize(8).text('ACME Corp - Confidential', 40, 25);
        doc.fontSize(10).text(paragraphText(p, 3), 40, 120, { width: 500 });
        doc.fontSize(8).text(`Page ${p} of 4`, 40, 810);
      }
    });
    const { blocks, pageCount } = await parsePdf(pdf, opts);
    expect(pageCount).toBe(4);
    const text = allText(blocks);
    expect(text).not.toContain('ACME Corp');
    expect(text).not.toMatch(/Page \d of 4/);
    expect(text).toContain('purchase order');
  });

  it('reads a two-column page column by column', async () => {
    const left = Array.from({ length: 4 }, (_, i) => `Left column paragraph ${i + 1}. ${paragraphText(i, 2)}`).join(
      ' ',
    );
    const right = Array.from(
      { length: 4 },
      (_, i) => `Right column paragraph ${i + 1}. ${paragraphText(i + 3, 2)}`,
    ).join(' ');
    const pdf = await makePdf((doc) => {
      doc.fontSize(16).text('Quarterly Market Review', 40, 50, { width: 515 });
      doc.fontSize(10).text(left, 40, 90, { width: 245, align: 'justify' });
      doc.fontSize(10).text(right, 310, 90, { width: 245, align: 'justify' });
    });
    const text = allText((await parsePdf(pdf, opts)).blocks);
    const lastLeft = text.indexOf('Left column paragraph 4');
    const firstRight = text.indexOf('Right column paragraph 1');
    expect(lastLeft).toBeGreaterThan(-1);
    expect(firstRight).toBeGreaterThan(lastLeft);
    // No interleaving: the whole left column comes first.
    expect(text.indexOf('Right column paragraph 1')).toBeGreaterThan(text.indexOf('Left column paragraph 3'));
  });

  it('merges a table that continues on the next page and drops the repeated header', async () => {
    const header = ['Item', 'Quantity', 'Unit price'];
    const pdf = await makePdf((doc) => {
      doc.fontSize(10).text(paragraphText(0, 4), 40, 60, { width: 500 });
      drawTable(doc, [header, ['Bolts', '100', '0.10'], ['Nuts', '200', '0.05'], ['Washers', '300', '0.02']], {
        x: 40,
        y: 700,
        widths: [150, 100, 100],
      });
      doc.addPage();
      drawTable(doc, [header, ['Screws', '400', '0.08'], ['Rivets', '150', '0.12']], {
        x: 40,
        y: 60,
        widths: [150, 100, 100],
      });
      doc.fontSize(10).text(paragraphText(2, 3), 40, 200, { width: 500 });
    });
    const [table, ...rest] = tables((await parsePdf(pdf, opts)).blocks);
    expect(rest).toHaveLength(0);
    expect(table!.rows.map((r) => r[0])).toEqual(['Item', 'Bolts', 'Nuts', 'Washers', 'Screws', 'Rivets']);
    expect(table!.rowPages).toEqual([1, 1, 1, 1, 2, 2]);
    expect(table!.pageEnd).toBe(2);
  });

  it('repairs words hyphenated across line breaks', async () => {
    const pdf = await makePdf((doc) => {
      doc.fontSize(10).text('The contractor must provide comprehensive insur-', 40, 80);
      doc.fontSize(10).text('ance coverage for the full duration of the project.', 40, 93);
    });
    const text = allText((await parsePdf(pdf, opts)).blocks);
    expect(text).toContain('comprehensive insurance coverage');
  });

  // Regression: an early version turned "forty-five" into "fortyfive" when the
  // compound happened to break at its own hyphen.
  it('keeps real compounds that break at their hyphen', async () => {
    const pdf = await makePdf((doc) => {
      doc.fontSize(10).text('Invoices are payable within forty-five days of receipt.', 40, 60);
      doc.fontSize(10).text('Refunds are processed within forty-', 40, 100);
      doc.fontSize(10).text('five days, and a non-', 40, 113);
      doc.fontSize(10).text('disclosure agreement applies to all parties.', 40, 126);
    });
    const text = allText((await parsePdf(pdf, opts)).blocks);
    expect(text).toContain('within forty-five days, and a non-disclosure agreement');
    expect(text).not.toContain('fortyfive');
  });

  it('warns about pages without text and rejects fully scanned PDFs', async () => {
    const partial = await makePdf((doc) => {
      doc.fontSize(10).text(paragraphText(0, 3), 40, 80, { width: 500 });
      doc.addPage(); // blank, like a scanned page
      doc.addPage();
      doc.fontSize(10).text(paragraphText(1, 3), 40, 80, { width: 500 });
    });
    const parsed = await parsePdf(partial, opts);
    expect(parsed.warnings.join(' ')).toMatch(/Page 2 contains no extractable text/);

    const blank = await makePdf((doc) => {
      doc.addPage();
    });
    await expect(parsePdf(blank, opts)).rejects.toBeInstanceOf(UnprocessableDocumentError);
  });

  it('rejects PDFs over the page limit and corrupt files with readable messages', async () => {
    const pdf = await makePdf((doc) => {
      for (let i = 0; i < 3; i++) {
        if (i) doc.addPage();
        doc.text(paragraphText(i, 1), 40, 80);
      }
    });
    await expect(parsePdf(pdf, { maxPdfPages: 2 })).rejects.toThrow(/more than the 2-page limit/);
    await expect(parsePdf(Buffer.from('%PDF-1.7 garbage'), opts)).rejects.toBeInstanceOf(UnprocessableDocumentError);
  });
});
