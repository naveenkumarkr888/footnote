// Generates "Larkspur annual report 2025.pdf": a fictional annual report with
// a two-column letter, headings, bullet lists, tables, running headers and
// footers, and a long table that continues across pages. Every company,
// person and figure in it is invented.
//
// Usage (from the repository root): node docs/samples/make-annual-report.mjs
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), 'Larkspur annual report 2025.pdf');

const doc = new PDFDocument({
  size: 'LETTER',
  margins: { top: 72, bottom: 72, left: 72, right: 72 },
  bufferPages: true,
  info: {
    Title: 'Larkspur Freight Annual Report 2025',
    Author: 'Larkspur Freight (fictional sample)',
    CreationDate: new Date('2026-02-20T00:00:00Z'),
  },
});
doc.pipe(createWriteStream(out));

const LEFT = 72;
const WIDTH = doc.page.width - 144;
const BODY = { font: 'Helvetica', size: 11 };

function body() {
  doc.font(BODY.font).fontSize(BODY.size).fillColor('#222');
}

function section(title, { newPage = true } = {}) {
  if (newPage) doc.addPage();
  doc.font('Helvetica-Bold').fontSize(18).fillColor('#111').text(title, LEFT, doc.y, { width: WIDTH });
  doc.moveDown(0.6);
  body();
}

function subheading(title) {
  doc.moveDown(0.4);
  doc.font('Helvetica-Bold').fontSize(12.5).fillColor('#111').text(title, LEFT, doc.y, { width: WIDTH });
  doc.moveDown(0.3);
  body();
}

function para(text) {
  body();
  doc.text(text, LEFT, doc.y, { width: WIDTH, lineGap: 2 });
  doc.moveDown(0.7);
}

function bullets(items) {
  body();
  for (const item of items) {
    doc.text(`•  ${item}`, LEFT + 12, doc.y, { width: WIDTH - 12, lineGap: 2 });
    doc.moveDown(0.3);
  }
  doc.moveDown(0.5);
}

/** A ruled table. Rows never split; a table that reaches the page bottom continues with its header repeated. */
function table(headers, rows, widths, { align = [], totalRow = false, caption } = {}) {
  const pad = 4;
  const tableWidth = widths.reduce((a, b) => a + b, 0);
  const bottom = () => doc.page.height - doc.page.margins.bottom;
  const heightOf = (cells, font) => {
    doc.font(font).fontSize(10);
    return Math.max(...cells.map((c, i) => doc.heightOfString(c, { width: widths[i] - 2 * pad }))) + 2 * pad;
  };
  const drawRow = (cells, font, y) => {
    doc.font(font).fontSize(10).fillColor('#222');
    let x = LEFT;
    cells.forEach((c, i) => {
      doc.text(c, x + pad, y + pad, { width: widths[i] - 2 * pad, align: align[i] ?? 'left' });
      x += widths[i];
    });
  };
  const rule = (y, weight) =>
    doc
      .moveTo(LEFT, y)
      .lineTo(LEFT + tableWidth, y)
      .lineWidth(weight)
      .strokeColor('#9a9a9a')
      .stroke();

  if (caption) {
    doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#111').text(caption, LEFT, doc.y, { width: WIDTH });
    doc.moveDown(0.2);
  }
  let y = doc.y + 2;
  const header = () => {
    rule(y, 1);
    drawRow(headers, 'Helvetica-Bold', y);
    y += heightOf(headers, 'Helvetica-Bold');
    rule(y, 1);
  };
  if (y + heightOf(headers, 'Helvetica-Bold') + heightOf(rows[0], 'Helvetica') > bottom()) {
    doc.addPage();
    y = doc.page.margins.top;
  }
  header();
  rows.forEach((row, i) => {
    const font = totalRow && i === rows.length - 1 ? 'Helvetica-Bold' : 'Helvetica';
    const h = heightOf(row, font);
    if (y + h > bottom()) {
      doc.addPage();
      y = doc.page.margins.top;
      header();
    }
    drawRow(row, font, y);
    y += h;
    rule(y, 0.4);
  });
  doc.x = LEFT;
  doc.y = y + 14;
  body();
}

// ---------------------------------------------------------------------------
// Cover
// ---------------------------------------------------------------------------

doc.moveDown(6);
doc.font('Helvetica-Bold').fontSize(30).fillColor('#111').text('Larkspur Freight', LEFT, doc.y, { width: WIDTH });
doc.font('Helvetica').fontSize(20).fillColor('#333').text('Annual Report 2025', LEFT, doc.y, { width: WIDTH });
doc.moveDown(1.5);
doc
  .fontSize(12)
  .fillColor('#555')
  .text(
    'Regional less-than-truckload freight across the eastern, central and western United States and western Canada.',
    LEFT,
    doc.y,
    { width: WIDTH * 0.8 },
  );
doc.moveDown(3);
doc.font('Helvetica-Bold').fontSize(12).fillColor('#111').text('Contents', LEFT, doc.y);
doc.moveDown(0.4);
body();
for (const line of [
  '1. Letter from the chief executive',
  '2. 2025 at a glance',
  '3. Financial results',
  '4. Operations',
  '5. Fleet and sustainability',
  '6. People and safety',
  '7. Customers and technology',
  '8. Principal risks',
  '9. Outlook for 2026',
  'Appendix A. Terminal network',
]) {
  doc.text(line, LEFT, doc.y, { width: WIDTH });
}
doc.moveDown(4);
doc
  .fontSize(8.5)
  .fillColor('#777')
  .text('Sample document for Footnote. Larkspur Freight is a fictional company; all names and figures are invented.', {
    width: WIDTH,
  });

// ---------------------------------------------------------------------------
// 1. Letter (two columns)
// ---------------------------------------------------------------------------

section('1. Letter from the chief executive');
const letter = [
  'Dear shareholders, customers and colleagues,',
  '2025 was the year Larkspur Freight showed that reliability and growth can go together. Revenue rose 9.2% to $412.6 million, our on-time delivery rate reached 94.2%, the best in our history, and we delivered 2.31 million shipments while our lost-time incident rate fell to 0.62.',
  'We grew fastest where we invested earliest. The West region, served by our Reno hub, grew 13.9% as e-commerce fulfilment customers joined the network. Canada grew 11.9% in its third full year since the Calgary hub opened. The Midwest grew more slowly, at 4.5%, because two large manufacturing customers reduced their volumes in the second half.',
  'Reliability remains our promise to customers, and not every hub kept it. Reno delivered 92.2% of shipments on time, the lowest in the network, mainly because freight waited too long on the dock during peak season. Fixing Reno is the operations team’s first priority for 2026: we are adding a second dock shift and a new yard management system there in the first quarter.',
  'We now run 64 battery-electric tractors, up from 18 a year ago, and emissions per shipment fell 6.6%. Electric tractors are not yet right for every route, but on short regional runs they already cost less to operate per mile than diesel.',
  'We ended the year with 3,180 colleagues. Driver turnover fell to 38% from 44%, which we credit to predictable home-time schedules and the new driver pay scale introduced in April.',
  'Looking ahead, we expect revenue of $440 million to $455 million in 2026, and we plan to open our sixth hub, in Nashville, Tennessee, in the third quarter. Thank you to every customer who trusted us with their freight, and to every colleague who delivered it.',
  'Dana Whitfield\nChief Executive Officer',
].join('\n');
body();
const columnGap = 24;
const letterHeight = doc.heightOfString(letter, {
  width: (WIDTH - columnGap) / 2,
  lineGap: 1.5,
  paragraphGap: 7,
});
doc.text(letter, LEFT, doc.y, {
  width: WIDTH,
  columns: 2,
  columnGap,
  height: letterHeight / 2 + 40,
  lineGap: 1.5,
  paragraphGap: 7,
  align: 'justify',
});

// ---------------------------------------------------------------------------
// 2. At a glance
// ---------------------------------------------------------------------------

section('2. 2025 at a glance');
para(
  'The table below summarises the year. Financial figures are in US dollars. Shipment and delivery figures cover all five hubs and their terminals.',
);
table(
  ['Measure', '2025', '2024'],
  [
    ['Revenue', '$412.6 million', '$377.9 million'],
    ['Operating income', '$34.7 million', '$29.1 million'],
    ['Operating margin', '8.4%', '7.7%'],
    ['Net income', '$22.9 million', '$18.6 million'],
    ['Shipments delivered', '2.31 million', '2.17 million'],
    ['On-time delivery', '94.2%', '92.8%'],
    ['Employees at year end', '3,180', '2,960'],
    ['Lost-time incident rate (per 200,000 hours)', '0.62', '0.81'],
  ],
  [250, 109, 109],
  { align: ['left', 'right', 'right'], caption: 'Table 1. Key figures' },
);
para(
  'Revenue growth came from new customers more than from price: average revenue per shipment rose 2.6%, while the number of shipments rose 6.5%. Operating margin improved for the third year in a row, helped by lower empty miles and by fuel costs that were stable for most of the year.',
);

// ---------------------------------------------------------------------------
// 3. Financial results
// ---------------------------------------------------------------------------

section('3. Financial results');
subheading('Revenue by region');
para(
  'All five regions grew in 2025. The West and Canada grew fastest; the Northeast remains our largest region by revenue. Quarterly revenue rose in every region through the year, with the usual peak in the fourth quarter.',
);
table(
  ['Region', 'Q1', 'Q2', 'Q3', 'Q4', '2025', '2024'],
  [
    ['Northeast', '27.4', '29.1', '30.6', '32.3', '119.4', '110.2'],
    ['Southeast', '21.8', '23.0', '24.5', '25.9', '95.2', '86.7'],
    ['Midwest', '19.6', '20.4', '21.1', '22.0', '83.1', '79.5'],
    ['West', '16.2', '17.5', '18.9', '20.1', '72.7', '63.8'],
    ['Canada', '9.8', '10.3', '10.7', '11.4', '42.2', '37.7'],
    ['Total', '94.8', '100.3', '105.8', '111.7', '412.6', '377.9'],
  ],
  [108, 56, 56, 56, 56, 68, 68],
  {
    align: ['left', 'right', 'right', 'right', 'right', 'right', 'right'],
    totalRow: true,
    caption: 'Table 2. Revenue by region and quarter, 2025 ($ million)',
  },
);
subheading('Costs and profit');
para(
  'Operating expenses were $377.9 million. Fuel cost $71.4 million, or 18.9% of operating expenses; we bought about 19 million gallons of diesel at an average of $3.76 per gallon. Salaries, wages and benefits were $171.2 million, up 8.1% with headcount and the new driver pay scale. Operating income rose 19.2% to $34.7 million.',
);
para(
  'Net income was $22.9 million, compared with $18.6 million in 2024. Interest expense fell to $5.3 million after we repaid $12.0 million of our term loan.',
);
subheading('Cash and investment');
para(
  'Capital expenditure was $31.5 million, of which $11.8 million went to battery-electric tractors and chargers, $9.6 million to replacement diesel tractors and trailers, and the rest to facilities and technology. Free cash flow was $18.2 million. At year end we held $46.3 million in cash, and total debt was $88.0 million.',
);

// ---------------------------------------------------------------------------
// 4. Operations
// ---------------------------------------------------------------------------

section('4. Operations');
para(
  'Freight moves through five hubs, each serving the terminals in its region (Appendix A lists every terminal). A shipment is on time when it is delivered within the window promised at booking. Dwell time is the average time a shipment waits at the hub between arrival and departure.',
);
table(
  ['Hub', 'Shipments (thousands)', 'On-time delivery', 'Average dwell (hours)', 'Damage claims per 10,000'],
  [
    ['Allentown, PA', '512', '95.8%', '6.1', '3.2'],
    ['Columbus, OH', '604', '94.9%', '5.4', '2.8'],
    ['Memphis, TN', '488', '93.1%', '7.9', '4.1'],
    ['Reno, NV', '391', '92.2%', '8.6', '3.7'],
    ['Calgary, AB', '315', '94.6%', '6.8', '2.5'],
    ['Network', '2,310', '94.2%', '6.8', '3.3'],
  ],
  [104, 88, 88, 92, 96],
  {
    align: ['left', 'right', 'right', 'right', 'right'],
    totalRow: true,
    caption: 'Table 3. Hub performance, 2025',
  },
);
para(
  'Columbus handled the most shipments and had the shortest dwell time, the result of the sortation upgrade completed there in 2024. Allentown had the best on-time record. Calgary had the fewest damage claims, which we attribute to its newer dock equipment.',
);
para(
  'Reno had the lowest on-time rate and the longest dwell. Volume there grew faster than dock capacity during the peak season, and shipments waited for outbound trailers. In the first quarter of 2026 Reno will add a second dock shift and a yard management system, and we expect its on-time rate to reach 94% by mid-year.',
);
para(
  'Memphis had the most damage claims per 10,000 shipments. Most claims came from mixed pallets of consumer electronics; the hub now wraps those pallets twice and photographs them at loading.',
);

// ---------------------------------------------------------------------------
// 5. Fleet and sustainability
// ---------------------------------------------------------------------------

section('5. Fleet and sustainability');
table(
  ['Vehicle type', 'End of 2024', 'End of 2025'],
  [
    ['Diesel tractors', '1,140', '1,085'],
    ['Battery-electric tractors', '18', '64'],
    ['Renewable natural gas tractors', '42', '55'],
    ['Trailers', '3,620', '3,790'],
    ['Electric yard trucks', '12', '31'],
  ],
  [250, 109, 109],
  { align: ['left', 'right', 'right'], caption: 'Table 4. Fleet at year end' },
);
para(
  'Battery-electric tractors run on regional routes of up to 180 miles a day, mostly out of Columbus and Allentown, where we installed 40 depot chargers in 2025. Their cost per mile, including charging, was 11% lower than diesel on comparable routes. Range in winter remains the main limit, which is why none are yet based in Calgary.',
);
para(
  'Emissions per shipment fell 6.6% to 41.3 kilograms of CO2 equivalent (2024: 44.2 kilograms). The improvement came from electric tractors, from lower empty miles, and from renewable natural gas tractors on the Memphis to Atlanta lane.',
);
subheading('Targets');
bullets([
  '120 battery-electric tractors in service by the end of 2026.',
  'Emissions per shipment 25% below the 2022 level by 2030.',
  'All hubs powered by renewable electricity by 2028; Columbus and Allentown already are.',
]);

// ---------------------------------------------------------------------------
// 6. People and safety
// ---------------------------------------------------------------------------

section('6. People and safety');
table(
  ['Function', '2025', '2024'],
  [
    ['Drivers', '1,460', '1,390'],
    ['Warehouse and hub operations', '1,105', '1,010'],
    ['Maintenance', '214', '198'],
    ['Sales and customer service', '186', '172'],
    ['Technology', '92', '74'],
    ['Corporate and administration', '123', '116'],
    ['Total', '3,180', '2,960'],
  ],
  [250, 109, 109],
  { align: ['left', 'right', 'right'], totalRow: true, caption: 'Table 5. Employees by function at year end' },
);
para(
  'Driver turnover fell to 38% from 44%. In April we introduced a pay scale that rewards safe miles and tenure, and every regional driver now knows their home-time schedule four weeks in advance. Hub staff turnover was 29%, unchanged from 2024.',
);
para(
  'The lost-time incident rate fell to 0.62 per 200,000 hours worked, from 0.81. The largest improvement was in hub operations, where powered pallet jacks with automatic speed limits replaced manual jacks at all five hubs. There were no fatalities in 2025.',
);

// ---------------------------------------------------------------------------
// 7. Customers and technology
// ---------------------------------------------------------------------------

section('7. Customers and technology');
para(
  'We served about 14,200 customers in 2025. Our largest customer, a national home-improvement retailer, accounted for 14% of revenue. Our ten largest customers together accounted for 46% of revenue, compared with 49% in 2024.',
);
para(
  'Customer satisfaction, measured by a quarterly survey, rose to 8.4 out of 10 from 8.1. Customers rated tracking accuracy and claims handling higher than a year ago, and pickup scheduling lower.',
);
subheading('Waypoint routing system');
para(
  'Waypoint, the routing system our technology team built in-house, plans every pickup and delivery route each night. In 2025 it reduced empty miles from 11.8% to 10.1% of all miles driven, and it now re-plans routes during the day when traffic or weather delays a truck by more than 30 minutes.',
);
para(
  'Customers can book shipments and track them through the Larkspur customer portal, which handled 71% of bookings in 2025, up from 62%.',
);

// ---------------------------------------------------------------------------
// 8. Risks
// ---------------------------------------------------------------------------

section('8. Principal risks');
para('These are the risks the board considers most likely to affect results, and how we manage them.');
subheading('Fuel prices');
para(
  'Fuel was 18.9% of operating expenses. A change of 10 cents in the average price of a gallon of diesel changes our annual fuel cost by about $1.9 million. Fuel surcharges recover most, but not all, of a price increase, and they recover it with a delay of about two weeks.',
);
subheading('Driver availability');
para(
  'If we cannot hire and keep enough drivers, we must turn freight away or pay other carriers to move it. Turnover improved to 38%, but competition for drivers remains intense, especially in the West.',
);
subheading('Customer concentration');
para(
  'Our largest customer accounted for 14% of revenue. Its contract runs until June 2027. Losing it would reduce revenue significantly, although the freight we carry for it has lower margins than our average.',
);
subheading('Cybersecurity');
para(
  'A successful ransomware attack could stop routing and billing for days. Waypoint and the customer portal are backed up every hour to a separate cloud account, and in 2025 we ran two recovery exercises that restored service within six hours.',
);
subheading('Electric fleet');
para(
  'Delays in grid connections could slow the rollout of chargers. The planned Reno charging depot is waiting for a utility upgrade now expected in the second half of 2026.',
);

// ---------------------------------------------------------------------------
// 9. Outlook
// ---------------------------------------------------------------------------

section('9. Outlook for 2026');
para('For 2026 we expect:');
bullets([
  'Revenue of $440 million to $455 million.',
  'Operating margin between 8.5% and 9.0%.',
  'Capital expenditure of about $38 million, including $14 million for electric tractors and chargers.',
  'A sixth hub, in Nashville, Tennessee, opening in the third quarter with 120 dock doors.',
  'An on-time delivery rate of at least 95% across the network.',
]);
para(
  'The outlook assumes an average diesel price of $3.70 to $3.90 per gallon and no recession in our main markets. It does not include acquisitions.',
);

// ---------------------------------------------------------------------------
// Appendix: a long table that continues across pages
// ---------------------------------------------------------------------------

section('Appendix A. Terminal network');
para(
  'Every terminal at the end of 2025, grouped by region. Hubs are marked. Staff counts include drivers based at the terminal.',
);
table(
  ['Terminal', 'Region', 'Opened', 'Dock doors', 'Staff'],
  [
    ['Allentown, PA (hub)', 'Northeast', '1996', '220', '610'],
    ['Albany, NY', 'Northeast', '2004', '48', '63'],
    ['Hartford, CT', 'Northeast', '2008', '40', '52'],
    ['Worcester, MA', 'Northeast', '2012', '36', '47'],
    ['Newark, NJ', 'Northeast', '2001', '64', '88'],
    ['Scranton, PA', 'Northeast', '1999', '30', '39'],
    ['Harrisburg, PA', 'Northeast', '2003', '44', '57'],
    ['Baltimore, MD', 'Northeast', '2010', '52', '71'],
    ['Memphis, TN (hub)', 'Southeast', '2002', '190', '540'],
    ['Atlanta, GA', 'Southeast', '2006', '72', '96'],
    ['Birmingham, AL', 'Southeast', '2011', '38', '49'],
    ['Charlotte, NC', 'Southeast', '2009', '46', '60'],
    ['Jacksonville, FL', 'Southeast', '2014', '42', '55'],
    ['Little Rock, AR', 'Southeast', '2013', '28', '36'],
    ['Jackson, MS', 'Southeast', '2016', '24', '31'],
    ['Knoxville, TN', 'Southeast', '2018', '32', '40'],
    ['Columbus, OH (hub)', 'Midwest', '1993', '240', '650'],
    ['Indianapolis, IN', 'Midwest', '1998', '70', '92'],
    ['Louisville, KY', 'Midwest', '2005', '54', '70'],
    ['Detroit, MI', 'Midwest', '2000', '60', '81'],
    ['Fort Wayne, IN', 'Midwest', '2007', '30', '38'],
    ['Toledo, OH', 'Midwest', '2002', '34', '44'],
    ['Cincinnati, OH', 'Midwest', '1997', '50', '66'],
    ['Grand Rapids, MI', 'Midwest', '2015', '32', '41'],
    ['Reno, NV (hub)', 'West', '2017', '160', '430'],
    ['Sacramento, CA', 'West', '2018', '56', '74'],
    ['Boise, ID', 'West', '2020', '30', '37'],
    ['Salt Lake City, UT', 'West', '2019', '48', '62'],
    ['Spokane, WA', 'West', '2021', '34', '41'],
    ['Fresno, CA', 'West', '2022', '36', '45'],
    ['Portland, OR', 'West', '2023', '44', '58'],
    ['Calgary, AB (hub)', 'Canada', '2022', '150', '380'],
    ['Edmonton, AB', 'Canada', '2022', '46', '59'],
    ['Saskatoon, SK', 'Canada', '2023', '26', '33'],
    ['Regina, SK', 'Canada', '2023', '24', '30'],
    ['Winnipeg, MB', 'Canada', '2024', '38', '49'],
    ['Red Deer, AB', 'Canada', '2025', '20', '26'],
  ],
  [150, 90, 70, 79, 79],
  { align: ['left', 'left', 'right', 'right', 'right'], caption: 'Table 6. Terminals at 31 December 2025' },
);

// ---------------------------------------------------------------------------
// Running header and footer on every page but the cover
// ---------------------------------------------------------------------------

const pages = doc.bufferedPageRange();
for (let i = pages.start + 1; i < pages.start + pages.count; i++) {
  doc.switchToPage(i);
  const bottomMargin = doc.page.margins.bottom;
  doc.page.margins.bottom = 0;
  doc.font('Helvetica').fontSize(8.5).fillColor('#777');
  doc.text('Larkspur Freight | Annual Report 2025', LEFT, 40, { width: WIDTH, lineBreak: false });
  doc.text(`Page ${i + 1} of ${pages.count}`, LEFT, doc.page.height - 48, {
    width: WIDTH,
    align: 'right',
    lineBreak: false,
  });
  doc.page.margins.bottom = bottomMargin;
}
doc.end();
process.stdout.write(`wrote ${out} (${pages.count} pages)\n`);
