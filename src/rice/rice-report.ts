// The inspection report in the layout of RiceAnalyzer v21, as PDF and Excel, and the comparison of several scans.
// Measured figures and estimates by eye are always labelled. Nothing here may read as a laboratory certificate.
import * as PDFDocument from 'pdfkit';
import { RiceScan } from '@prisma/client';
import { pdfText } from '../common/pdf/pdf.util';
import { Cell, renderXlsx } from '../common/xlsx/xlsx.util';
import { Assessment, checksOf, DISCLAIMER, grainGroup, lengthName, Measurement, Opinion, Results, SAMPLE, shapeName, wholeLength } from './rice.util';

export type SavedAssessment = Partial<Assessment> & { scoreBasis?: string[] | null; opinion?: Opinion | null };
/** Only ever the owner's: buyers get a report without reference, name or phone. */
export type Private = { reference: string | null; name: string | null; phone: string | null; grains: [number, number][] } | null;
type Bar = [label: string, pct: number | null | undefined, colour: string];
type Row = [label: string, value: Cell];

const GREEN = '#173D2B', INK = '#202923', MUTED = '#66736B', LINE = '#E5EAE5', TINT = '#F2F5F1';
export const GROUPS: { key: 'whole' | 'headBroken' | 'b1' | 'b2' | 'b3'; name: string; share: string; colour: string }[] = [
  { key: 'whole', name: 'Whole', share: '85% or more', colour: '#2E7D5B' }, { key: 'headBroken', name: 'Head broken', share: '65 to 84%', colour: '#8FBF9F' }, { key: 'b1', name: 'B1', share: '50 to 64%', colour: '#D9A441' }, { key: 'b2', name: 'B2', share: '25 to 49%', colour: '#CC7A3B' }, { key: 'b3', name: 'B3', share: 'under 25%', colour: '#B3372E' },
];
const NOT_MEASURED = 'Not measured', NOT_JUDGED = 'Not assessed', WORD = { PASS: 'Passed', WARN: 'Warning', FAIL: 'Problem' };
const when = (d: Date) => new Date(d).toLocaleString('en-GB', { timeZone: 'Asia/Karachi', dateStyle: 'medium', timeStyle: 'short' });
const list = (v: (string | null | undefined)[] | undefined) => v?.filter(Boolean).join(', ') || null;

/** One reading of a scan, used by the PDF, the Excel file and the comparison. */
export function reportData(s: RiceScan, own: Private) {
  const r = s.results as unknown as Results | null, a = (s.assessment ?? {}) as unknown as SavedAssessment, v: Partial<Assessment['variety']> = a.variety ?? {}, o = a.opinion, paddy = s.sampleType === 'PADDY';
  const main: Partial<Assessment['mainVariety']> = a.mainVariety ?? {}, moisture = s.moisturePct === null ? null : Number(s.moisturePct);
  return {
    r, a, number: s.scanNumber, score: s.score, grade: s.grade, checks: checksOf(r, a, moisture !== null), grains: own && r ? own.grains : [],
    sample: [['Report', s.scanNumber], ['Date', when(s.createdAt)], ['Sample type', SAMPLE[s.sampleType].name], ['Declared variety', s.variety], ['Sample reference', own?.reference], ['Contact', own?.name], ['Phone', own?.phone]].filter((x) => x[1]) as Row[],
    variety: [
      ['Likely variety, by appearance', v.name ?? 'Cannot be determined'], ['Confidence', v.confidence ?? NOT_JUDGED], ['Reason for confidence', v.confidenceReason], ['Looks the same as', v.sameLookAs], ['Could also be', list(v.alternatives)], ['Category', v.category], ['Origin', v.origin],
      ['Photo quality', a.imageQuality], ['Ruler', r ? `Yes, ${r.pxPerMm} pixels per mm, set by the user` : 'No measurement. No sizes are given.'],
      ['Grains measured', r ? `${r.grainCount}. Left out: ${r.touching} touching, ${r.cut} cut off by the edge` : NOT_MEASURED], ['Average length, whole grains', r ? `${r.avgLengthMm} mm` : NOT_MEASURED], ['Average width, whole grains', r ? `${r.avgWidthMm} mm` : NOT_MEASURED], ['Length to width', r ? r.lwRatio : NOT_MEASURED],
      ...(r && !paddy ? [['Length and shape', `${lengthName(r)}, ${shapeName(r).toLowerCase()}`]] : []),
      ['Moisture, stated by the user', moisture === null ? 'Not given' : `${moisture}%`], ['Moisture, guessed by eye', a.moistureEstimate && moisture === null ? `${a.moistureEstimate.pct}% (${(a.moistureEstimate.confidence ?? 'low').toLowerCase()} confidence). ${a.moistureEstimate.cues ?? ''}`.trim() : null],
    ].filter((x) => x[1] !== null && x[1] !== undefined) as Row[],
    mix: [
      ['Main variety', [main.name ?? v.name ?? 'Cannot be determined', main.pct != null && `about ${main.pct}%`].filter(Boolean).join(', ')], ['Based on', main.basis],
      ...(a.otherVarieties?.length ? a.otherVarieties.map((x) => [`${x.kind ?? 'Other'} variety mixed in`, [x.name, x.pct != null && `about ${x.pct}%`, x.cues].filter(Boolean).join(', ')]) : [['Other varieties', 'None seen']]), ['Note', a.otherVarietiesNote],
    ].filter((x) => x[1]) as Row[],
    quality: [
      ['Milling', a.millingDegree], ['Grain curve', a.shape], ['Surface', a.surface], ['Whiteness, of 100', a.whiteness], ['Uniformity, of 100', a.uniformity], ['Chalk type', a.chalkType], ['Tip broken, by eye', o?.tipBrokenPct == null ? null : `${o.tipBrokenPct}%`],
      ...(a.paddy ? [['Husk colour', a.paddy.huskColour], ['Husk condition', a.paddy.huskCondition]] : []),
    ].filter((x) => x[1] !== null && x[1] !== undefined) as Row[],
    opinion: (o ? [['Price level', o.priceTier], ['Market', o.market]] : []).filter((x) => x[1]) as Row[],
    breakage: (r ? [...GROUPS.map((g) => [`${g.name} (${g.share})`, r[`${g.key}Pct`], g.colour]), ['Total broken (B1, B2, B3)', r.brokenPct, '#B3372E'], ['Head rice (whole, head broken)', r.headRicePct, '#2E7D5B']] : []) as Bar[],
    defects: [
      ['Chalky', a.chalkyPct, '#7C6BA6'], ['Yellow', a.yellowPct, '#D9A441'], ['Discoloured', a.discolouredPct, '#D9A441'], ['Immature', a.immaturePct, '#66736B'], ['Damaged or insect-eaten', a.damagedPct, '#CC7A3B'], ['Dead grains', a.deadPct, '#B3372E'], ['Foreign matter', a.foreignMatterPct, '#B3372E'],
      ...(paddy ? [['Green or immature paddy', a.paddy?.greenPct, '#6E9E4F'], ['Filled grains', a.paddy?.filledPct, '#2E7D5B'], ['Empty or light grains', a.paddy?.unfilledPct, '#B3372E'], ['Anything that is not paddy', a.paddy?.otherMatterPct, '#B3372E']] : [['Paddy or husk', a.paddyHuskPct, '#CC7A3B']]), ['Total mixed in', a.admixturePct, '#2F5D8A'],
    ] as Bar[],
    sizes: (r ? [['Extra long (over 7 mm)', r.sizes.extraLongPct, '#2F5D8A'], ['Long (6 to 7 mm)', r.sizes.longPct, '#7C6BA6'], ['Medium (5 to 6 mm)', r.sizes.mediumPct, '#2E7D5B'], ['Short (under 5 mm)', r.sizes.shortPct, '#D9A441']] : []) as Bar[],
    colours: (a.colours ?? []).map((c) => [c.label, c.pct, '#66736B']) as Bar[], colour: [a.colour && `Main colour: ${a.colour}`, a.colourNote].filter(Boolean).join('. ') || null,
    cannotAssess: a.cannotAssess ?? [], reasoning: v.reasoning ?? null, observations: a.observations ?? null, conclusion: a.conclusion ?? null,
    scoreText: s.score === null ? `No score or grade. ${r ? 'Chalky or damaged grains could not be judged from the photo.' : 'The grains were not measured.'}` : `${s.score} of 100: ${s.grade}`, scoreBasis: a.scoreBasis?.length ? `Starts at 100. ${a.scoreBasis.join(', ')}.` : null,
  };
}
type Data = ReturnType<typeof reportData>;
const OPINION = "Claude's opinion from the photo, not an official grade or price";
const BY_EYE = 'Estimated by eye by artificial intelligence';
const FOOT = `${DISCLAIMER} Percentages of measured grains are by number, not weight. For a sale that needs certified quality, use an approved laboratory.`;

// ─── PDF ────────────────────────────────────────────────────────────────────
function paper(title: string, landscape = false) {
  const doc = new PDFDocument({ size: 'A4', layout: landscape ? 'landscape' : 'portrait', margin: 0, bufferPages: true, info: { Title: title, Author: 'AgriConnect' } });
  const chunks: Buffer[] = [], done = new Promise<Buffer>((ok, no) => { doc.on('data', (c) => chunks.push(c)); doc.on('end', () => ok(Buffer.concat(chunks))); doc.on('error', no); });
  const L = 40, W = doc.page.width - 80, H = doc.page.height, state = { y: 0 };
  const font = (size: number, colour = INK, bold = false) => doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor(colour);
  const put = (v: Cell, x: number, y: number, width: number, align: 'left' | 'right' | 'center' = 'left') => doc.text(pdfText(v), x, y, { width, align });
  const tall = (v: Cell, width: number) => doc.heightOfString(pdfText(v), { width });
  const room = (h: number) => { if (state.y + h <= H - 62) return false; doc.addPage(); doc.rect(0, 0, doc.page.width, 6).fill(GREEN); state.y = 28; return true; };
  const head = (sub: string) => {
    doc.rect(0, 0, doc.page.width, 52).fill(GREEN);
    font(15, '#FFFFFF', true); put(title, L, 12, W - 130); font(9, '#BFD6C7'); put(sub, L, 32, W - 130);
    font(13, '#FFFFFF', true); put('AgriConnect', L + W - 130, 18, 130, 'right');
    doc.rect(L, 62, W, 22).fillAndStroke('#FBF4E3', '#E6D3A0'); font(9.5, '#8A5A0B', true); put(DISCLAIMER, L, 69, W, 'center'); state.y = 96;
  };
  const section = (name: string, note?: string, need = 50) => {
    room(need); doc.rect(L, state.y, W, 18).fill('#EAF1EB'); font(9, GREEN, true); put(name.toUpperCase(), L + 7, state.y + 5, W - 14);
    if (note) { const at = doc.font('Helvetica-Bold').fontSize(9).widthOfString(name.toUpperCase()); font(8, MUTED); put(note, L + at + 16, state.y + 5.5, W - at - 24, 'right'); }
    state.y += 22;
  };
  /** A bordered table. Cells wrap, and the heading row repeats on a new page. */
  const table = (heads: string[], widths: number[], rows: Cell[][], colourOf?: (row: number, col: number) => string | undefined, paired = true) => {
    const line = (cells: Cell[], paint: (i: number) => void, h: number) => { let x = L; cells.forEach((c, i) => { doc.rect(x, state.y, widths[i], h).lineWidth(0.5).strokeColor(LINE).stroke(); paint(i); put(c, x + 5, state.y + 4, widths[i] - 10); x += widths[i]; }); state.y += h; };
    const top = () => { doc.rect(L, state.y, W, 16).fill(GREEN); line(heads, () => font(8, '#FFFFFF', true), 16); };
    room(40); top();
    rows.forEach((cells, n) => {
      font(8.5); const h = Math.max(...cells.map((c, i) => tall(c, widths[i] - 10))) + 8;
      if (room(h)) top();
      if (n % 2) doc.rect(L, state.y, W, h).fill(TINT);
      line(cells, (i) => font(8.5, colourOf?.(n, i) ?? ((paired ? i % 2 : i) ? INK : MUTED), !!colourOf?.(n, i)), h);
    });
    state.y += 10;
  };
  /** Two columns of coloured bars; the figure is always printed, so colour is never the only sign. */
  const bars = (all: Bar[]) => {
    const half = (W - 24) / 2;
    for (let i = 0; i < all.length; i += 2) {
      room(18);
      all.slice(i, i + 2).forEach(([label, pct, colour], c) => {
        const x = L + c * (half + 24), from = x + 128, width = half - 128 - 52;
        font(8.5, INK); put(label, x, state.y + 3, 126);
        doc.roundedRect(from, state.y + 4, width, 6, 3).fill(LINE); if (pct) doc.roundedRect(from, state.y + 4, Math.max(3, (width * Math.min(100, pct)) / 100), 6, 3).fill(colour);
        font(pct == null ? 7 : 8.5, pct == null ? MUTED : INK, pct != null); put(pct == null ? NOT_JUDGED : `${pct}%`, from + width + 2, state.y + 3, 50, 'right');
      });
      state.y += 17;
    }
    state.y += 8;
  };
  const para = (text: string | null, name?: string) => {
    if (!text) return;
    if (name) { room(30); font(8.5, GREEN, true); put(name, L, state.y, W); state.y += 12; }
    // Very long text is printed sentence by sentence, so it runs on to the next page.
    font(9); const long = tall(text, W) > 200;
    for (const piece of pdfText(text).split(long ? /\n+|(?<=[.!?])\s+(?=[A-Z])/ : /\n+/).filter(Boolean)) { font(9); const h = tall(piece, W) + 2; room(h); font(9); put(piece, L, state.y, W); state.y += h; }
    state.y += 7;
  };
  const end = (ref: string) => {
    const { count } = doc.bufferedPageRange();
    for (let p = 0; p < count; p++) { doc.switchToPage(p); doc.moveTo(L, H - 48).lineTo(L + W, H - 48).lineWidth(0.5).strokeColor(LINE).stroke(); font(7, MUTED); put(FOOT, L, H - 42, W - 130); put(`${ref}  |  Page ${p + 1} of ${count}`, L + W - 125, H - 42, 125, 'right'); }
    doc.end(); return done;
  };
  return { doc, L, W, state, font, put, room, head, section, table, bars, para, end };
}

export async function reportPdf(d: Data): Promise<Buffer> {
  const p = paper('Rice and Paddy Photo Report'), { W } = p;
  p.head(d.sample.slice(0, 3).map((x) => x[1]).join('   |   '));
  p.section('Sample information'); p.table(['Detail', 'Value', 'Detail', 'Value'], [W * 0.18, W * 0.32, W * 0.18, W * 0.32], pairs(d.sample));
  p.section('Validation', { PASS: 'All checks passed', WARN: 'Passed with warnings', FAIL: 'Some figures do not fit together' }[d.checks.overall]);
  // As in the original: every problem and warning, and the first three checks that passed.
  p.table(['Status', 'Details'], [W * 0.14, W * 0.86], trimmed(d).map((c) => [WORD[c.level], c.text]), (n, i) => (i === 0 ? { PASS: '#256B4A', WARN: '#8A5A0B', FAIL: '#9B2C24' }[trimmed(d)[n].level] : undefined));
  p.section('Variety and measurement'); p.table(['Parameter', 'Value'], [W * 0.3, W * 0.7], d.variety); p.para(d.reasoning, 'Why this variety');
  p.section('Main and other varieties', BY_EYE); p.table(['Parameter', 'Value'], [W * 0.3, W * 0.7], d.mix);
  p.section('Quality', undefined, 90);
  p.font(d.score === null ? 9.5 : 14, GREEN, true); p.put(`${d.score === null ? '' : 'Indicative score: '}${d.scoreText}`, p.L, p.state.y + 2, W); p.state.y += 22;
  if (d.score !== null) { p.doc.roundedRect(p.L, p.state.y, W, 7, 3.5).fill(LINE); if (d.score) p.doc.roundedRect(p.L, p.state.y, (W * d.score) / 100, 7, 3.5).fill(d.score >= 75 ? '#2E7D5B' : d.score >= 60 ? '#D9A441' : '#B3372E'); p.state.y += 13; p.font(8, MUTED); p.put(d.scoreBasis ?? '', p.L, p.state.y, W); p.state.y = p.doc.y + 8; }
  if (d.quality.length) p.table(['Parameter', 'Value', 'Parameter', 'Value'], [W * 0.24, W * 0.26, W * 0.24, W * 0.26], pairs(d.quality));
  if (d.opinion.length) { p.section('Price and market', OPINION); p.table(['Parameter', 'Value'], [W * 0.3, W * 0.7], d.opinion); }
  if (d.r) { p.section('Broken grains', 'Measured. Share of a whole grain\'s length', 100); p.bars(d.breakage); } else { p.section('Broken grains'); p.para('Not measured, so broken grains and sizes are not given.'); }
  p.section('Defects', BY_EYE, 120); p.bars(d.defects);
  if (d.r) { p.section('Size of whole grains', 'Measured', 60); p.bars(d.sizes); }
  if (d.colours.length || d.colour) { p.section('Colour', BY_EYE); p.bars(d.colours); p.para(d.colour); }
  if (d.cannotAssess.length) { p.section('Cannot be judged from a photo'); p.para(`${d.cannotAssess.join(', ')}. These need a laboratory or an instrument.`); }
  if (d.observations || d.conclusion) { p.section('Observations and conclusion', BY_EYE); p.para(d.observations, 'Observations'); p.para(d.conclusion, 'Conclusion'); }
  return p.end(d.number);
}
const trimmed = (d: Data) => { let passed = 0; return d.checks.items.filter((c) => c.level !== 'PASS' || passed++ < 3); };
const pairs = (rows: Row[]): Cell[][] => rows.reduce((all: Cell[][], x, i) => { if (i % 2) all[all.length - 1].splice(2, 2, ...x); else all.push([...x, '', '']); return all; }, []);

// ─── EXCEL ──────────────────────────────────────────────────────────────────
export function reportXlsx(d: Data): Buffer {
  const rows: Cell[][] = [], headings: number[] = [];
  const block = (name: string, lines: Cell[][]) => { if (!lines.length) return; rows.push([]); headings.push(rows.length); rows.push([name, '']); rows.push(...lines); };
  const figures = (b: Bar[]) => b.map(([label, pct]) => [`${label}, %`, pct ?? NOT_JUDGED]);
  headings.push(0); rows.push(['Rice and Paddy Photo Report', d.number], [DISCLAIMER]);
  block('Sample information', d.sample); block('Validation', d.checks.items.map((c) => [WORD[c.level], c.text])); block('Variety and measurement', [...d.variety, ['Why this variety', d.reasoning]].filter((x) => x[1] !== null));
  block('Main and other varieties (by eye)', d.mix); block('Quality', [['Indicative score', d.scoreText], ...(d.scoreBasis ? [['Score made up of', d.scoreBasis]] : []), ...d.quality]); block(`Price and market (${OPINION})`, d.opinion);
  block('Broken grains (measured)', d.r ? figures(d.breakage) : [['Broken grains', NOT_MEASURED]]); block('Defects (by eye)', figures(d.defects)); block('Size of whole grains (measured)', figures(d.sizes)); block('Colour (by eye)', [...figures(d.colours), ...(d.colour ? [['Colour', d.colour]] : [])]);
  block('Cannot be judged from a photo', d.cannotAssess.map((x) => [x])); block('Observations and conclusion (by eye)', [['Observations', d.observations], ['Conclusion', d.conclusion]].filter((x) => x[1]));
  const sheets = [{ name: 'Photo report', widths: [40, 80], rows, headings }];
  if (d.grains.length) {
    const typical = wholeLength(d.grains.map((g) => g[0]));
    sheets.push({ name: 'Individual grains', widths: [10, 14, 14, 16, 16], headings: [0], rows: [['Grain', 'Length (mm)', 'Width (mm)', 'Length to width', 'Group'], ...d.grains.map(([l, w], i) => [i + 1, l, w, Math.round((l / w) * 10) / 10, grainGroup(l, typical)]), [], [DISCLAIMER]] });
  }
  return renderXlsx(sheets);
}

// ─── COMPARISON ─────────────────────────────────────────────────────────────
export type Comparison = { scans: { id: string; scanNumber: string; reference: string | null; createdAt: Date }[]; rows: { label: string; values: (string | number | null)[]; best: number[] }[] };
/** The original's comparison. The best figure is marked only between scans that really have one. */
export function compare(scans: RiceScan[]): Comparison {
  const all = scans.map((s) => reportData(s, null));
  const row = (label: string, get: (d: Data, s: RiceScan) => Cell, good?: 'high' | 'low') => {
    const values = all.map((d, i) => get(d, scans[i]) ?? null), known = values.filter((v): v is number => typeof v === 'number');
    const target = good && known.length > 1 && new Set(known).size > 1 ? Math[good === 'high' ? 'max' : 'min'](...known) : null;
    return { label, values, best: target === null ? [] : values.flatMap((v, i) => (v === target ? [i] : [])) };
  };
  const mixed = (kind: string) => (d: Data) => { const x = d.a.otherVarieties?.find((o) => o.kind === kind); return x ? [x.name, x.pct != null && `about ${x.pct}%`].filter(Boolean).join(', ') : 'None seen'; };
  return {
    scans: scans.map((s) => ({ id: s.id, scanNumber: s.scanNumber, reference: s.sampleReference, createdAt: s.createdAt })),
    rows: [
      row('Sample type', (_, s) => SAMPLE[s.sampleType].name), row('Likely variety', (d) => d.a.variety?.name), row('Confidence', (d) => d.a.variety?.confidence), row('Indicative grade', (d) => d.grade), row('Indicative score, of 100', (d) => d.score, 'high'), row('Moisture stated by the user, %', (_, s) => (s.moisturePct === null ? null : Number(s.moisturePct))),
      row('Average length, mm', (d) => d.r?.avgLengthMm), row('Average width, mm', (d) => d.r?.avgWidthMm), row('Length to width', (d) => d.r?.lwRatio), row('Whole grains, %', (d) => d.r?.wholePct, 'high'), row('Head broken, %', (d) => d.r?.headBrokenPct), row('B1, %', (d) => d.r?.b1Pct, 'low'), row('B2, %', (d) => d.r?.b2Pct, 'low'), row('B3, %', (d) => d.r?.b3Pct, 'low'), row('Total broken, %', (d) => d.r?.brokenPct, 'low'), row('Head rice, %', (d) => d.r?.headRicePct, 'high'),
      row('Chalky by eye, %', (d) => d.a.chalkyPct, 'low'), row('Yellow by eye, %', (d) => d.a.yellowPct), row('Discoloured by eye, %', (d) => d.a.discolouredPct), row('Damaged by eye, %', (d) => d.a.damagedPct), row('Total mixed in by eye, %', (d) => d.a.admixturePct), row('Main variety, about %', (d) => d.a.mainVariety?.pct), row('Basmati mixed in', mixed('Basmati')), row('Non-Basmati mixed in', mixed('Non-Basmati')),
      row('Whiteness, of 100', (d) => d.a.whiteness), row('Uniformity, of 100', (d) => d.a.uniformity), row('Milling', (d) => d.a.millingDegree), row("Market (Claude's opinion)", (d) => d.a.opinion?.market), row("Price level (Claude's opinion)", (d) => d.a.opinion?.priceTier), row('Measured with a ruler', (d) => (d.r ? 'Yes' : 'No')), row('Validation', (d) => WORD[d.checks.overall]),
    ].filter((x) => x.values.some((v) => v !== null)),
  };
}
const names = (c: Comparison) => c.scans.map((s) => [s.scanNumber, s.reference].filter(Boolean).join('\n'));
export function comparePdf(c: Comparison): Promise<Buffer> {
  const p = paper('Rice Photo Comparison', true), each = (p.W * 0.76) / c.scans.length;
  p.head(`${c.scans.length} samples   |   ${when(new Date())}`);
  p.section('Samples'); p.table(['Scan', ...c.scans.map((s) => s.scanNumber)], [p.W * 0.24, ...c.scans.map(() => each)], [['Sample reference', ...c.scans.map((s) => s.reference ?? 'None')], ['Scanned', ...c.scans.map((s) => when(s.createdAt))]], undefined, false);
  p.section('Results', 'Best figure in bold green'); p.table(['Parameter', ...c.scans.map((s) => s.scanNumber)], [p.W * 0.24, ...c.scans.map(() => each)], c.rows.map((x) => [x.label, ...x.values.map((v) => v ?? 'None')]), (n, i) => (i && c.rows[n].best.includes(i - 1) ? '#256B4A' : undefined), false);
  return p.end('Comparison');
}
export const compareXlsx = (c: Comparison): Buffer => renderXlsx([{ name: 'Comparison', widths: [36, ...c.scans.map(() => 30)], headings: [0, 4], rows: [['Rice Photo Comparison'], [DISCLAIMER], ['Made on', when(new Date())], [], ['Parameter', ...names(c)], ['Scanned', ...c.scans.map((s) => when(s.createdAt))], ...c.rows.map((x) => [x.label, ...x.values])] }]);
export const grainsWithGroup = (m: Measurement): [number, number, string][] => { if (!m.grains.length) return []; const typical = wholeLength(m.grains.map((g) => g[0])); return m.grains.map(([l, w]) => [l, w, grainGroup(l, typical)]); };
