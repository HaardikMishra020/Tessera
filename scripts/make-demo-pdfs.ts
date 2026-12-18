import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage } from 'pdf-lib';

/**
 * `pnpm demo:pdfs` (Spec 03, T3.2): writes the three demo statements to `fixtures/demo/pdf/`.
 * Every value is invented. The rows use the demo `transaction` fields (date, reference,
 * counterparty identifier from `fixtures/demo/parties.json`, category, amount, currency), so an
 * AI parser targeting `transaction` can map them one to one.
 *
 * - `statement-2026-11.pdf`: one page, a table of eight dated movements between an opening and a
 *   closing balance.
 * - `statement-2026-10.pdf`: two pages; the table continues on page two under repeated headers.
 * - `statement-2026-09-scanned.pdf`: one page that is a single grayscale image (a "scan") with no
 *   text layer; one amount is partly covered by a smudge, so extraction should be less certain.
 *
 * The output is deterministic (seeded values, fixed document dates): running the script again
 * rewrites identical files.
 */

const OUT_DIR = resolve(import.meta.dirname, '..', 'fixtures', 'demo', 'pdf');
const FIXED_DATE = new Date('2026-12-01T09:00:00Z');
const A4: [number, number] = [595.28, 841.89];

const COUNTERPARTIES = [
  'Alpha Ltd',
  'Beta GmbH',
  'Gamma SA',
  'Delta Inc',
  'Epsilon BV',
  'Zeta AB',
] as const;
const CATEGORIES = ['rent', 'services', 'supplies', 'travel', 'utilities'] as const;

interface Movement {
  date: string;
  reference: string;
  counterparty: string;
  category: string;
  amount: number;
  currency: 'GBP' | 'EUR';
}

/** mulberry32: small, seeded and good enough for invented figures. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function movements(
  seed: number,
  month: string,
  count: number,
  firstRef: number,
  currency: 'GBP' | 'EUR',
): Movement[] {
  const random = prng(seed);
  const days = Array.from({ length: count }, () => 1 + Math.floor(random() * 28)).sort(
    (a, b) => a - b,
  );
  return days.map((day, i) => ({
    date: `${month}-${String(day).padStart(2, '0')}`,
    reference: `ST-${firstRef + i}`,
    counterparty: COUNTERPARTIES[Math.floor(random() * COUNTERPARTIES.length)] ?? 'Alpha Ltd',
    category: CATEGORIES[Math.floor(random() * CATEGORIES.length)] ?? 'services',
    amount: Math.round((20 + random() * 4980) * 100) / 100,
    currency,
  }));
}

const money = (n: number): string =>
  n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ---------------------------------------------------------------------------------------------
// Text statements
// ---------------------------------------------------------------------------------------------

const COLUMNS = [
  { title: 'Date', x: 50, align: 'left' },
  { title: 'Reference', x: 125, align: 'left' },
  { title: 'Counterparty', x: 205, align: 'left' },
  { title: 'Category', x: 320, align: 'left' },
  { title: 'Amount', x: 490, align: 'right' },
  { title: 'Currency', x: 500, align: 'left' },
] as const;

interface Fonts {
  regular: PDFFont;
  bold: PDFFont;
}

function cell(
  page: PDFPage,
  font: PDFFont,
  text: string,
  column: (typeof COLUMNS)[number],
  y: number,
): void {
  const size = 9;
  const x = column.align === 'right' ? column.x - font.widthOfTextAtSize(text, size) : column.x;
  page.drawText(text, { x, y, size, font, color: rgb(0.1, 0.1, 0.1) });
}

function letterhead(
  page: PDFPage,
  fonts: Fonts,
  period: string,
  pageNo: number,
  pages: number,
): number {
  page.drawText('Harbourline Demo Bank', { x: 50, y: 790, size: 16, font: fonts.bold });
  page.drawText('Account statement (invented data for the Tessera demo)', {
    x: 50,
    y: 772,
    size: 9,
    font: fonts.regular,
  });
  page.drawText(`Account DEMO-00-1234 | Period ${period} | Page ${pageNo} of ${pages}`, {
    x: 50,
    y: 758,
    size: 9,
    font: fonts.regular,
  });
  return 720;
}

function tableHeader(page: PDFPage, fonts: Fonts, y: number): number {
  for (const column of COLUMNS) cell(page, fonts.bold, column.title, column, y);
  page.drawLine({
    start: { x: 50, y: y - 4 },
    end: { x: 545, y: y - 4 },
    thickness: 0.6,
    color: rgb(0.4, 0.4, 0.4),
  });
  return y - 18;
}

function balanceRow(
  page: PDFPage,
  fonts: Fonts,
  label: string,
  date: string,
  amount: number,
  currency: string,
  y: number,
): number {
  const [dateCol, , counterpartyCol, , amountCol, currencyCol] = COLUMNS;
  cell(page, fonts.bold, date, dateCol, y);
  cell(page, fonts.bold, label, counterpartyCol, y);
  cell(page, fonts.bold, money(amount), amountCol, y);
  cell(page, fonts.bold, currency, currencyCol, y);
  return y - 16;
}

function movementRow(page: PDFPage, fonts: Fonts, m: Movement, y: number): number {
  const values = [m.date, m.reference, m.counterparty, m.category, money(m.amount), m.currency];
  COLUMNS.forEach((column, i) => cell(page, fonts.regular, values[i] ?? '', column, y));
  return y - 16;
}

async function textStatement(options: {
  period: string;
  openingDate: string;
  closingDate: string;
  opening: number;
  rows: Movement[];
  rowsPerPage: number[];
}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Account statement ${options.period}`);
  doc.setCreator('Tessera demo fixtures');
  doc.setProducer('pdf-lib');
  doc.setCreationDate(FIXED_DATE);
  doc.setModificationDate(FIXED_DATE);
  const fonts = {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
  };
  const currency = options.rows[0]?.currency ?? 'GBP';
  let balance = options.opening;
  let next = 0;
  const pages = options.rowsPerPage.length;
  options.rowsPerPage.forEach((count, index) => {
    const page = doc.addPage(A4);
    let y = letterhead(page, fonts, options.period, index + 1, pages);
    if (index > 0) {
      page.drawText('Movements (continued)', { x: 50, y, size: 11, font: fonts.bold });
      y -= 22;
    } else {
      page.drawText('Movements', { x: 50, y, size: 11, font: fonts.bold });
      y -= 22;
    }
    y = tableHeader(page, fonts, y);
    if (index === 0)
      y = balanceRow(page, fonts, 'Opening balance', options.openingDate, balance, currency, y);
    for (const m of options.rows.slice(next, next + count)) {
      y = movementRow(page, fonts, m, y);
      balance += m.amount;
    }
    next += count;
    if (index === pages - 1)
      balanceRow(page, fonts, 'Closing balance', options.closingDate, balance, currency, y - 4);
    else
      page.drawText('Continued on the next page.', {
        x: 50,
        y: 60,
        size: 8,
        font: fonts.regular,
      });
  });
  return doc.save({ useObjectStreams: false });
}

// ---------------------------------------------------------------------------------------------
// Scanned statement: a raster image drawn with a 5x7 bitmap font, no text layer
// ---------------------------------------------------------------------------------------------

/** Rows top to bottom, five columns each; `#` is ink. */
const GLYPHS: Record<string, string> = {
  ' ': '...../...../...../...../...../...../.....',
  '-': '...../...../...../#####/...../...../.....',
  '.': '...../...../...../...../...../.##../.##..',
  ',': '...../...../...../...../.##../..#../.#...',
  ':': '...../.##../.##../...../.##../.##../.....',
  '/': '...../....#/...#./..#../.#.../#..../.....',
  '(': '...#./..#../.#.../.#.../.#.../..#../...#.',
  ')': '.#.../..#../...#./...#./...#./..#../.#...',
  '0': '.###./#...#/#..##/#.#.#/##..#/#...#/.###.',
  '1': '..#../.##../..#../..#../..#../..#../.###.',
  '2': '.###./#...#/....#/...#./..#../.#.../#####',
  '3': '#####/...#./..#../...#./....#/#...#/.###.',
  '4': '...#./..##./.#.#./#..#./#####/...#./...#.',
  '5': '#####/#..../####./....#/....#/#...#/.###.',
  '6': '..##./.#.../#..../####./#...#/#...#/.###.',
  '7': '#####/....#/...#./..#../.#.../.#.../.#...',
  '8': '.###./#...#/#...#/.###./#...#/#...#/.###.',
  '9': '.###./#...#/#...#/.####/....#/...#./.##..',
  A: '.###./#...#/#...#/#####/#...#/#...#/#...#',
  B: '####./#...#/#...#/####./#...#/#...#/####.',
  C: '.###./#...#/#..../#..../#..../#...#/.###.',
  D: '###../#..#./#...#/#...#/#...#/#..#./###..',
  E: '#####/#..../#..../####./#..../#..../#####',
  F: '#####/#..../#..../####./#..../#..../#....',
  G: '.###./#...#/#..../#.###/#...#/#...#/.####',
  H: '#...#/#...#/#...#/#####/#...#/#...#/#...#',
  I: '.###./..#../..#../..#../..#../..#../.###.',
  J: '..###/...#./...#./...#./...#./#..#./.##..',
  K: '#...#/#..#./#.#../##.../#.#../#..#./#...#',
  L: '#..../#..../#..../#..../#..../#..../#####',
  M: '#...#/##.##/#.#.#/#.#.#/#...#/#...#/#...#',
  N: '#...#/#...#/##..#/#.#.#/#..##/#...#/#...#',
  O: '.###./#...#/#...#/#...#/#...#/#...#/.###.',
  P: '####./#...#/#...#/####./#..../#..../#....',
  Q: '.###./#...#/#...#/#...#/#.#.#/#..#./.##.#',
  R: '####./#...#/#...#/####./#.#../#..#./#...#',
  S: '.####/#..../#..../.###./....#/....#/####.',
  T: '#####/..#../..#../..#../..#../..#../..#..',
  U: '#...#/#...#/#...#/#...#/#...#/#...#/.###.',
  V: '#...#/#...#/#...#/#...#/#...#/.#.#./..#..',
  W: '#...#/#...#/#...#/#.#.#/#.#.#/#.#.#/.#.#.',
  X: '#...#/#...#/.#.#./..#../.#.#./#...#/#...#',
  Y: '#...#/#...#/.#.#./..#../..#../..#../..#..',
  Z: '#####/....#/...#./..#../.#.../#..../#####',
  a: '...../...../.###./....#/.####/#...#/.####',
  b: '#..../#..../#.##./##..#/#...#/#...#/####.',
  c: '...../...../.###./#..../#..../#...#/.###.',
  d: '....#/....#/.##.#/#..##/#...#/#...#/.####',
  e: '...../...../.###./#...#/#####/#..../.###.',
  f: '..##./.#..#/.#.../###../.#.../.#.../.#...',
  g: '...../.###./#...#/#...#/.####/....#/####.',
  h: '#..../#..../#.##./##..#/#...#/#...#/#...#',
  i: '..#../...../.##../..#../..#../..#../.###.',
  j: '...#./...../..##./...#./...#./#..#./.##..',
  k: '#..../#..../#..#./#.#../##.../#.#../#..#.',
  l: '.##../..#../..#../..#../..#../..#../.###.',
  m: '...../...../##.#./#.#.#/#.#.#/#...#/#...#',
  n: '...../...../#.##./##..#/#...#/#...#/#...#',
  o: '...../...../.###./#...#/#...#/#...#/.###.',
  p: '...../####./#...#/#...#/####./#..../#....',
  q: '...../...../.##.#/#..##/.####/....#/....#',
  r: '...../...../#.##./##..#/#..../#..../#....',
  s: '...../...../.###./#..../.###./....#/####.',
  t: '.#.../.#.../###../.#.../.#.../.#..#/..##.',
  u: '...../...../#...#/#...#/#...#/#..##/.##.#',
  v: '...../...../#...#/#...#/#...#/.#.#./..#..',
  w: '...../...../#...#/#...#/#.#.#/#.#.#/.#.#.',
  x: '...../...../#...#/.#.#./..#../.#.#./#...#',
  y: '...../...../#...#/#...#/.####/....#/.###.',
  z: '...../...../#####/...#./..#../.#.../#####',
};

class Raster {
  readonly pixels: Uint8Array;
  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.pixels = new Uint8Array(width * height).fill(255);
  }

  set(x: number, y: number, value: number): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const i = y * this.width + x;
    this.pixels[i] = Math.min(this.pixels[i] ?? 255, value);
  }

  text(text: string, x: number, y: number, scale: number, ink = 30): void {
    let cx = x;
    for (const ch of text) {
      const glyph = GLYPHS[ch];
      if (glyph === undefined) throw new Error(`No glyph for "${ch}"`);
      glyph.split('/').forEach((row, gy) => {
        [...row].forEach((dot, gx) => {
          if (dot !== '#') return;
          for (let dy = 0; dy < scale; dy++)
            for (let dx = 0; dx < scale; dx++)
              this.set(cx + gx * scale + dx, y + gy * scale + dy, ink);
        });
      });
      cx += 6 * scale;
    }
  }

  textRight(text: string, right: number, y: number, scale: number): void {
    this.text(text, right - text.length * 6 * scale + scale, y, scale);
  }

  line(x0: number, x1: number, y: number, thickness: number): void {
    for (let x = x0; x <= x1; x++) for (let t = 0; t < thickness; t++) this.set(x, y + t, 90);
  }

  /** A soft grey blot, as a coffee ring or a fold leaves on paper. */
  smudge(cx: number, cy: number, rx: number, ry: number): void {
    for (let y = cy - ry; y <= cy + ry; y++)
      for (let x = cx - rx; x <= cx + rx; x++) {
        const d = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
        if (d <= 1) this.set(x, y, Math.round(120 + 100 * d));
      }
  }

  speckle(random: () => number, count: number): void {
    for (let i = 0; i < count; i++)
      this.set(
        Math.floor(random() * this.width),
        Math.floor(random() * this.height),
        Math.floor(140 + random() * 80),
      );
  }
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = (CRC_TABLE[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** An 8-bit grayscale PNG, unfiltered rows. */
function png(raster: Raster): Uint8Array {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(raster.width, 0);
  header.writeUInt32BE(raster.height, 4);
  header.writeUInt8(8, 8); // bit depth
  header.writeUInt8(0, 9); // grayscale
  const rows = Buffer.alloc((raster.width + 1) * raster.height);
  for (let y = 0; y < raster.height; y++) {
    rows[y * (raster.width + 1)] = 0;
    rows.set(
      raster.pixels.subarray(y * raster.width, (y + 1) * raster.width),
      y * (raster.width + 1) + 1,
    );
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(rows, { level: 9 })),
    pngChunk('IEND', new Uint8Array()),
  ]);
}

async function scannedStatement(rows: Movement[], opening: number): Promise<Uint8Array> {
  // A4 at 150 dots per inch.
  const raster = new Raster(1240, 1754);
  const s = 3;
  raster.text('Harbourline Demo Bank', 90, 90, 5);
  raster.text('Account statement (invented data for the Tessera demo)', 90, 150, 2);
  raster.text('Account DEMO-00-1234   Period 1 to 30 September 2026   Page 1 of 1', 90, 180, 2);
  raster.text('Movements', 90, 260, 4);
  const columns = { date: 90, reference: 300, counterparty: 480, category: 750, amountRight: 1060 };
  const currencyX = 1080;
  let y = 330;
  raster.text('Date', columns.date, y, s);
  raster.text('Reference', columns.reference, y, s);
  raster.text('Counterparty', columns.counterparty, y, s);
  raster.text('Category', columns.category, y, s);
  raster.textRight('Amount', columns.amountRight, y, s);
  raster.text('Cur', currencyX, y, s);
  raster.line(90, 1150, y + 28, 2);
  y += 50;
  let balance = opening;
  const currency = rows[0]?.currency ?? 'GBP';
  raster.text('2026-09-01', columns.date, y, s);
  raster.text('Opening balance', columns.counterparty, y, s);
  raster.textRight(money(balance), columns.amountRight, y, s);
  raster.text(currency, currencyX, y, s);
  y += 40;
  rows.forEach((m, i) => {
    raster.text(m.date, columns.date, y, s);
    raster.text(m.reference, columns.reference, y, s);
    raster.text(m.counterparty, columns.counterparty, y, s);
    raster.text(m.category, columns.category, y, s);
    raster.textRight(money(m.amount), columns.amountRight, y, s);
    raster.text(m.currency, currencyX, y, s);
    // The fourth row's amount sits under a smudge: legible with effort, never certain.
    if (i === 3) raster.smudge(columns.amountRight - 60, y + 10, 70, 22);
    balance += m.amount;
    y += 40;
  });
  raster.line(90, 1150, y - 6, 2);
  raster.text('2026-09-30', columns.date, y + 10, s);
  raster.text('Closing balance', columns.counterparty, y + 10, s);
  raster.textRight(money(balance), columns.amountRight, y + 10, s);
  raster.text(currency, currencyX, y + 10, s);
  raster.speckle(prng(9), 2500);

  const doc = await PDFDocument.create();
  doc.setTitle('Scanned account statement 2026-09');
  doc.setCreator('Tessera demo fixtures');
  doc.setProducer('pdf-lib');
  doc.setCreationDate(FIXED_DATE);
  doc.setModificationDate(FIXED_DATE);
  const image = await doc.embedPng(png(raster));
  const page = doc.addPage(A4);
  page.drawImage(image, { x: 0, y: 0, width: A4[0], height: A4[1] });
  return doc.save({ useObjectStreams: false });
}

async function main(): Promise<void> {
  await mkdir(OUT_DIR, { recursive: true });
  const november = movements(11, '2026-11', 8, 1101, 'GBP');
  const october = movements(10, '2026-10', 40, 1001, 'EUR');
  const september = movements(9, '2026-09', 6, 901, 'GBP');
  const files: [string, Uint8Array][] = [
    [
      'statement-2026-11.pdf',
      await textStatement({
        period: '1 to 30 November 2026',
        openingDate: '2026-11-01',
        closingDate: '2026-11-30',
        opening: 12_500,
        rows: november,
        rowsPerPage: [8],
      }),
    ],
    [
      'statement-2026-10.pdf',
      await textStatement({
        period: '1 to 31 October 2026',
        openingDate: '2026-10-01',
        closingDate: '2026-10-31',
        opening: 48_200,
        rows: october,
        rowsPerPage: [34, 6],
      }),
    ],
    ['statement-2026-09-scanned.pdf', await scannedStatement(september, 9_850)],
  ];
  for (const [name, bytes] of files) {
    await writeFile(resolve(OUT_DIR, name), bytes);
    console.log(`[demo:pdfs] wrote fixtures/demo/pdf/${name} (${bytes.length} bytes)`);
  }
}

await main();
