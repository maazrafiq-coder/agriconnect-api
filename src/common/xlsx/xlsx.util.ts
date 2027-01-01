// A small Excel (.xlsx) writer: sheets of text and numbers, bold headings and column widths. No formulas.
// Text is always stored as text, so a value such as "=1+1" typed by a user can never run in Excel.
import { crc32, deflateRawSync } from 'zlib';

export type Cell = string | number | null | undefined;
export interface Sheet { name: string; widths: number[]; rows: Cell[][]; headings?: number[] } // headings: row numbers from 0

const esc = (v: string) => v
  // eslint-disable-next-line no-control-regex -- characters that XML does not allow
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const column = (i: number): string => (i < 26 ? '' : column(Math.floor(i / 26) - 1)) + String.fromCharCode(65 + (i % 26));
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', PKG = 'http://schemas.openxmlformats.org/package/2006';

function sheetXml(s: Sheet) {
  const bold = new Set(s.headings);
  const rows = s.rows.map((cells, r) => `<row r="${r + 1}">${cells.map((v, c) => {
    if (v === null || v === undefined || v === '') return '';
    const at = `r="${column(c)}${r + 1}" s="${bold.has(r) ? 1 : 2}"`;
    return typeof v === 'number' && Number.isFinite(v) ? `<c ${at}><v>${v}</v></c>` : `<c ${at} t="inlineStr"><is><t xml:space="preserve">${esc(String(v).slice(0, 32000))}</t></is></c>`;
  }).join('')}</row>`).join('');
  return `${HEAD}<worksheet xmlns="${MAIN}"><cols>${s.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${rows}</sheetData></worksheet>`;
}

/** Packs the files the way a .xlsx needs: an ordinary zip. */
function zip(files: [string, string][]): Buffer {
  const parts: Buffer[] = [], index: Buffer[] = []; let at = 0;
  for (const [name, text] of files) {
    const raw = Buffer.from(text, 'utf8'), packed = deflateRawSync(raw), path = Buffer.from(name);
    const facts = Buffer.alloc(26); // version, flags, method, time, date, checksum, sizes, name length, extra length
    facts.writeUInt16LE(20, 0); facts.writeUInt16LE(8, 4); facts.writeUInt16LE(0x21, 8); facts.writeUInt32LE(crc32(raw), 10); facts.writeUInt32LE(packed.length, 14); facts.writeUInt32LE(raw.length, 18); facts.writeUInt16LE(path.length, 22);
    const local = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), facts, path, packed]);
    const tail = Buffer.alloc(14); tail.writeUInt32LE(at, 10);
    index.push(Buffer.concat([Buffer.from('PK\x01\x02\x14\x00', 'latin1'), facts, tail, path]));
    parts.push(local); at += local.length;
  }
  const list = Buffer.concat(index), end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1'); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(list.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, list, end]);
}

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export function renderXlsx(sheets: Sheet[]): Buffer {
  const each = (f: (n: number, s: Sheet) => string) => sheets.map((s, i) => f(i + 1, s)).join('');
  return zip([
    ['[Content_Types].xml', `${HEAD}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${each((n) => `<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)}</Types>`],
    ['_rels/.rels', `${HEAD}<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>${each((n, s) => `<sheet name="${esc(s.name.replace(/[[\]:*?/\\]/g, ' ').slice(0, 31))}" sheetId="${n}" r:id="rId${n}"/>`)}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${HEAD}<Relationships xmlns="${PKG}/relationships">${each((n) => `<Relationship Id="rId${n}" Type="${REL}/worksheet" Target="worksheets/sheet${n}.xml"/>`)}<Relationship Id="rId${sheets.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', `${HEAD}<styleSheet xmlns="${MAIN}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEAF1EB"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf xfId="0"/><xf xfId="0" fontId="1" fillId="2" applyFont="1" applyFill="1"/><xf xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1" horizontal="left"/></xf></cellXfs></styleSheet>`],
    ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)] as [string, string]),
  ]);
}
