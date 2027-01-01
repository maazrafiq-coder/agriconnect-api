// src/common/pdf/pdf.util.ts
//
// Every downloadable document (seller, transport, laboratory and storage invoices, Goods Receipt Note,
// Gate Out Pass) is drawn here with pdfkit, so they share one formal layout:
//   letterhead + title | key facts strip | issued by / billed to | details | items table | totals |
//   payment schedule | notes | footer with page numbers
// Heights are measured before drawing, so long names and terms wrap instead of overlapping.
import * as PDFDocument from 'pdfkit';

export interface PdfLineItem {
  label: string;
  quantity?: string; // e.g. "50 40kg bags"
  rate?: number;     // unit price
  amount?: number;   // omit for a plain informational row with no amount column
}

export interface PdfScheduleRow { label: string; due: string; amount: number }

export interface PdfDocumentSpec {
  documentTitle: string; // e.g. "STORAGE INVOICE"
  documentNumber: string; // e.g. "INV-2026-000001"
  issuedAt: Date;
  dueText?: string; // shown in the key facts strip (invoices only)
  fromLines: string[];
  toLines: string[];
  fromLabel?: string; // default "Issued by"
  toLabel?: string;   // default "Billed to" when there is a total, otherwise "Issued to"
  meta?: [string, string][]; // extra key/value rows above the table (booking ref, commodity, etc.)
  lineItems: PdfLineItem[];
  schedule?: PdfScheduleRow[];
  totalLabel?: string;
  statement?: boolean; // a record of money already paid: shows a total, but is not an invoice
  totalAmount?: number;
  footerNote?: string;
}

const GREEN = '#173F2B';
const INK = '#1C2A22';
const MUTED = '#5F6C64';
const LINE = '#D5DDD7';
const TINT = '#F2F6F3';
const LEFT = 48;
const RIGHT = 547;
const WIDTH = RIGHT - LEFT;
const BOTTOM = 770; // the footer lives below this

// The built-in PDF fonts only cover Western characters: anything else would print as stray symbols.
export function pdfText(value: unknown): string {
  return String(value ?? '')
    .replace(/\s*→\s*/g, ' to ')
    .replace(/₨\s*/g, 'PKR ')
    .replace(/×/g, 'x')
    .replace(/[\u2010-\u2012\u2212]/g, '-')
    // eslint-disable-next-line no-control-regex -- deliberately keeps only characters the font can draw
    .replace(/[^\n\u0020-\u007e\u00a0-\u00ff\u2013\u2014\u2018\u2019\u201c\u201d\u2022\u2026]/g, '?');
}

export const pdfDate = (d: Date) => d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Karachi' });

export function formatAmount(n: number): string {
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function renderPdfDocument(spec: PdfDocumentSpec): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 0, bufferPages: true, info: { Title: `${spec.documentTitle} ${spec.documentNumber}`, Author: 'AgriConnect' } });
    const chunks: Buffer[] = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const hasTotal = spec.totalAmount !== undefined;
    const isInvoice = hasTotal && !spec.statement;
    let y = 0;
    const font = (size: number, color = INK, bold = false) => doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor(color);
    // Draws wrapped text and returns its height.
    const put = (value: string, x: number, top: number, width: number, align: 'left' | 'right' | 'center' = 'left') => {
      const t = pdfText(value);
      const h = doc.heightOfString(t, { width, align });
      doc.text(t, x, top, { width, align });
      return h;
    };
    const measure = (value: string, width: number) => doc.heightOfString(pdfText(value), { width });
    const rule = (top: number, color = LINE, from = LEFT) => doc.moveTo(from, top).lineTo(RIGHT, top).lineWidth(0.75).strokeColor(color).stroke();
    const newPage = () => { doc.addPage(); doc.rect(0, 0, doc.page.width, 6).fill(GREEN); y = 40; };
    const room = (h: number) => { if (y + h > BOTTOM) { newPage(); return true; } return false; };
    const heading = (value: string, x = LEFT, top = y) => { font(8, MUTED, true); doc.text(pdfText(value).toUpperCase(), x, top, { characterSpacing: 0.6 }); };

    // ── Letterhead ──
    doc.rect(0, 0, doc.page.width, 6).fill(GREEN);
    font(19, GREEN, true); put('AgriConnect', LEFT, 34, 220);
    font(8.5, MUTED); put('Pakistan Agricultural Marketplace', LEFT, 57, 220);
    font(17, INK, true); put(spec.documentTitle, 268, 34, RIGHT - 268, 'right');
    font(10, MUTED); put(spec.documentNumber, 268, 57, RIGHT - 268, 'right');
    rule(82, GREEN);

    // ── Key facts ──
    const facts: [string, string][] = [
      [isInvoice ? 'Invoice number' : 'Document number', spec.documentNumber],
      [isInvoice ? 'Invoice date' : 'Date', pdfDate(spec.issuedAt)],
      ...(spec.dueText ? [['Due date', spec.dueText] as [string, string]] : []),
      ...(isInvoice ? [['Amount due', `PKR ${formatAmount(spec.totalAmount!)}`] as [string, string]] : []),
    ];
    const cell = WIDTH / facts.length;
    font(10, INK, true);
    const factsHeight = 32 + Math.max(...facts.map(([, v]) => measure(v, cell - 20)));
    doc.rect(LEFT, 96, WIDTH, factsHeight).fill(TINT);
    facts.forEach(([k, v], i) => {
      heading(k, LEFT + 10 + i * cell, 106);
      font(10, INK, true); put(v, LEFT + 10 + i * cell, 119, cell - 20);
    });
    y = 96 + factsHeight + 20;

    // ── Parties ──
    const half = WIDTH / 2 - 12;
    const party = (title: string, lines: string[], x: number) => {
      heading(title, x);
      let top = y + 14;
      lines.map((l) => l?.trim()).filter(Boolean).forEach((line, i) => {
        font(i === 0 ? 11 : 9.5, i === 0 ? INK : MUTED, i === 0);
        top += put(line, x, top, half) + 2;
      });
      return top;
    };
    y = Math.max(
      party(spec.fromLabel || 'Issued by', spec.fromLines, LEFT),
      party(spec.toLabel || (isInvoice ? 'Billed to' : 'Issued to'), spec.toLines, LEFT + WIDTH / 2 + 12),
    ) + 16;

    // ── Details: label column + wrapped value column ──
    if (spec.meta?.length) {
      rule(y); y += 10;
      spec.meta.forEach(([k, v]) => {
        font(9.5, INK); const h = Math.max(12, measure(v, WIDTH - 140));
        room(h + 5);
        font(9.5, MUTED); put(k, LEFT, y, 130);
        font(9.5, INK); put(v, LEFT + 140, y, WIDTH - 140);
        y += h + 5;
      });
      y += 10;
    }

    // ── Items ── (quantity / unit price / amount columns appear only when some row uses them)
    const hasRate = spec.lineItems.some((i) => i.quantity !== undefined || i.rate !== undefined);
    const hasAmount = spec.lineItems.some((i) => i.amount !== undefined);
    const cols = { qty: hasRate ? 95 : 0, rate: hasRate ? 80 : 0, amount: hasAmount ? 100 : 0 };
    const descWidth = WIDTH - cols.qty - cols.rate - cols.amount - 16 - 24;
    const at = { no: LEFT + 8, desc: LEFT + 32, qty: RIGHT - cols.amount - cols.rate - cols.qty, rate: RIGHT - cols.amount - cols.rate, amount: RIGHT - cols.amount };
    const tableHead = () => {
      doc.rect(LEFT, y, WIDTH, 22).fill(GREEN);
      font(8.5, '#FFFFFF', true);
      put('#', at.no, y + 7, 20); put('Description', at.desc, y + 7, descWidth);
      if (hasRate) { put('Quantity', at.qty, y + 7, cols.qty - 8, 'right'); put('Unit price', at.rate, y + 7, cols.rate - 8, 'right'); }
      if (hasAmount) put('Amount (PKR)', at.amount, y + 7, cols.amount - 8, 'right');
      y += 22;
    };
    room(60); tableHead();
    spec.lineItems.forEach((item, i) => {
      font(9.5, INK);
      const h = Math.max(measure(item.label, descWidth), item.quantity ? measure(item.quantity, cols.qty - 8) : 0) + 14;
      if (room(h)) tableHead();
      font(9.5, MUTED); put(String(i + 1), at.no, y + 7, 20);
      font(9.5, INK); put(item.label, at.desc, y + 7, descWidth);
      if (item.quantity !== undefined) put(item.quantity, at.qty, y + 7, cols.qty - 8, 'right');
      if (item.rate !== undefined) put(formatAmount(item.rate), at.rate, y + 7, cols.rate - 8, 'right');
      if (item.amount !== undefined) put(formatAmount(item.amount), at.amount, y + 7, cols.amount - 8, 'right');
      y += h;
      rule(y);
    });

    // ── Total ──
    if (hasTotal) {
      room(44); y += 10;
      doc.rect(RIGHT - 260, y, 260, 28).fill(TINT);
      font(9.5, INK, true); put(spec.totalLabel || 'Total', RIGHT - 250, y + 9, 100);
      font(11.5, GREEN, true); put(`PKR ${formatAmount(spec.totalAmount!)}`, RIGHT - 158, y + 8, 150, 'right');
      y += 28;
    }
    y += 22;

    // ── Payment schedule ──
    if (spec.schedule?.length) {
      room(50); heading('Payment schedule'); y += 14; rule(y);
      spec.schedule.forEach((s) => {
        font(9.5, INK); const h = Math.max(measure(s.due, 250), measure(s.label, 120)) + 12;
        room(h);
        put(s.label, LEFT, y + 6, 120); font(9.5, MUTED); put(s.due, LEFT + 130, y + 6, 250);
        font(9.5, INK, true); put(formatAmount(s.amount), RIGHT - 110, y + 6, 102, 'right');
        y += h; rule(y);
      });
      y += 18;
    }

    if (spec.footerNote) {
      font(9, MUTED); const h = measure(spec.footerNote, WIDTH);
      room(h + 16); heading('Notes'); y += 13;
      font(9, MUTED); put(spec.footerNote, LEFT, y, WIDTH);
    }

    // ── Footer on every page ──
    const { count } = doc.bufferedPageRange();
    for (let p = 0; p < count; p++) {
      doc.switchToPage(p);
      rule(786); font(8, MUTED);
      put('System-generated by AgriConnect. No signature is required.', LEFT, 794, 360);
      put(`${spec.documentNumber}  |  Page ${p + 1} of ${count}`, RIGHT - 200, 794, 200, 'right');
    }
    doc.end();
  });
}
