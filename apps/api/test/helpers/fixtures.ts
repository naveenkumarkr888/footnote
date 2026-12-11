import PDFDocument from 'pdfkit';
import { Document, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow, TextRun } from 'docx';

type PdfDoc = InstanceType<typeof PDFDocument>;

/** Build a PDF in memory. Small margins so tests can place text freely without auto page breaks. */
export function makePdf(draw: (doc: PdfDoc) => void): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 10, bottom: 10, left: 40, right: 40 },
      autoFirstPage: true,
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.font('Helvetica');
    draw(doc);
    doc.end();
  });
}

/** Draw a simple grid table; `align` per column. Returns the y after the last row. */
export function drawTable(
  doc: PdfDoc,
  rows: string[][],
  opts: { x: number; y: number; widths: number[]; align?: ('left' | 'right')[]; rowHeight?: number; fontSize?: number },
): number {
  let y = opts.y;
  doc.fontSize(opts.fontSize ?? 10);
  for (const row of rows) {
    let x = opts.x;
    let tallest = 0;
    row.forEach((cell, i) => {
      const width = opts.widths[i]!;
      const h = doc.heightOfString(cell, { width });
      doc.text(cell, x, y, { width, align: opts.align?.[i] ?? 'left', lineBreak: true });
      tallest = Math.max(tallest, h);
      x += width + 20;
    });
    y += Math.max(opts.rowHeight ?? 16, tallest + 4);
  }
  return y;
}

export const LOREM = [
  'The supplier shall deliver all goods within thirty days of receiving a purchase order.',
  'Late deliveries incur a penalty of two percent of the order value for each week of delay.',
  'Either party may terminate this agreement with ninety days written notice to the other party.',
  'All disputes will be resolved by binding arbitration in the city where the buyer is located.',
  'Confidential information must not be disclosed to third parties without prior written consent.',
  'Invoices are payable within forty-five days and must reference the purchase order number.',
];

export function paragraphText(seed: number, sentences = 6): string {
  return Array.from({ length: sentences }, (_, i) => LOREM[(seed + i) % LOREM.length]).join(' ');
}

export async function makeDocx(): Promise<Buffer> {
  const cell = (text: string) => new TableCell({ children: [new Paragraph(text)] });
  const doc = new Document({
    sections: [
      {
        children: [
          new Paragraph({ text: 'Travel Policy', heading: HeadingLevel.HEADING_1 }),
          new Paragraph({ children: [new TextRun('Employees may book economy class for flights under six hours.')] }),
          new Paragraph({ text: 'Per diem rates', heading: HeadingLevel.HEADING_2 }),
          new Table({
            rows: [
              new TableRow({ children: [cell('City'), cell('Daily rate'), cell('Currency')] }),
              new TableRow({ children: [cell('London'), cell('95'), cell('GBP')] }),
              new TableRow({ children: [cell('New York'), cell('120'), cell('USD')] }),
            ],
          }),
          new Paragraph({ text: 'Receipts are required for expenses above 25.', bullet: { level: 0 } }),
          new Paragraph({ text: 'Claims must be filed within 30 days.', bullet: { level: 0 } }),
        ],
      },
    ],
  });
  return Packer.toBuffer(doc);
}
