// Works out the figures from the measured grains and cleans Claude's answer. Ported from RiceAnalyzer v21 and corrected:
// no measurement means no sizes, breakage, score or grade; B2 and B3 come from their own counts.
import { BadRequestException } from '@nestjs/common';
import { RiceSampleType } from '@prisma/client';

export const ANALYZER_VERSION = 'agriconnect-1 (RiceAnalyzer v21)';
export const DISCLAIMER = 'Digital image assessment. Indicative only. Not a laboratory certificate.';
export const SAMPLE: Record<RiceSampleType, { prompt: 'milled_rice' | 'brown_rice' | 'paddy'; name: string }> = {
  MILLED_RICE: { prompt: 'milled_rice', name: 'White rice' }, BROWN_RICE: { prompt: 'brown_rice', name: 'Brown rice' }, PADDY: { prompt: 'paddy', name: 'Paddy' },
};
export const MIN_GRAINS = 20;
const MAX_GRAINS = 3000;

export type Measurement = { ok: boolean; reason?: string; pxPerMm: number | null; grains: [number, number][]; touching: number; cut: number };
export type Results = {
  grainCount: number; pxPerMm: number; touching: number; cut: number; avgLengthMm: number; avgWidthMm: number; lwRatio: number; typicalLengthMm: number;
  wholePct: number; headBrokenPct: number; b1Pct: number; b2Pct: number; b3Pct: number; brokenPct: number; headRicePct: number;
  sizes: { extraLongPct: number; longPct: number; mediumPct: number; shortPct: number };
  counts: { whole: number; headBroken: number; b1: number; b2: number; b3: number };
};

const r1 = (v: number) => Math.round(v * 10) / 10;
const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
const between = (v: any, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;

/** Reads the browser's measurement. Anything malformed is refused, never repaired. */
export function readMeasurement(raw: string): Measurement {
  let m: any;
  try { m = JSON.parse(raw); } catch { throw new BadRequestException('The measurement could not be read. Measure the photo again.'); }
  const bad = () => new BadRequestException('The measurement is not valid. Measure the photo again.');
  if (!m || typeof m !== 'object' || typeof m.ok !== 'boolean') throw bad();
  const count = (v: any) => (Number.isInteger(v) && v >= 0 && v <= 100_000 ? v : 0);
  if (!m.ok) return { ok: false, reason: typeof m.reason === 'string' ? m.reason.slice(0, 300) : 'The grains were not measured.', pxPerMm: between(m.pxPerMm, 0, 1000) ? m.pxPerMm : null, grains: [], touching: count(m.touching), cut: count(m.cut) };
  if (!between(m.pxPerMm, 5, 1000) || !Array.isArray(m.grains) || m.grains.length < MIN_GRAINS || m.grains.length > MAX_GRAINS) throw bad();
  if (!m.grains.every((g: any) => Array.isArray(g) && g.length === 2 && between(g[0], 0.3, 25) && between(g[1], 0.2, 12) && g[1] <= g[0] * 1.5)) throw bad();
  return { ok: true, pxPerMm: m.pxPerMm, grains: m.grains.map((g: any) => [g[0], g[1]]), touching: count(m.touching), cut: count(m.cut) };
}

/** The usual whole-grain length: the tallest 0.25 mm group in the upper part of the range. Same rule as the browser engine. */
export function wholeLength(lengths: number[]): number {
  const s = [...lengths].sort((a, b) => a - b), lo = s[0], hi = s[Math.floor((s.length - 1) * 0.95)];
  if (hi - lo < 0.5) return avg(s);
  const bin = 0.25, count = Math.ceil((hi - lo) / bin) + 1, hist = new Array(count).fill(0);
  for (const l of s) { const b = Math.floor((l - lo) / bin); if (b < count) hist[b]++; }
  let peak = Math.floor(count * 0.4);
  for (let b = peak + 1; b < count; b++) if (hist[b] > hist[peak]) peak = b;
  const group = s.filter((l) => l >= lo + (peak - 1) * bin && l <= lo + (peak + 2) * bin);
  return group.length > 1 ? avg(group) : hi;
}

/** v21's groups by share of the whole-grain length: whole from 85%, head broken 65%, B1 50%, B2 25%, B3 below. Percentages are by number of grains. */
export function workOut(m: Measurement): Results | null {
  if (!m.ok || m.grains.length < MIN_GRAINS) return null;
  const typical = wholeLength(m.grains.map((g) => g[0]));
  if (typical < 3 || typical > 14) return null;
  const share = (lo: number, hi: number) => m.grains.filter((g) => g[0] >= typical * lo && g[0] < typical * hi);
  const whole = share(0.85, Infinity), hb = share(0.65, 0.85), b1 = share(0.5, 0.65), b2 = share(0.25, 0.5), b3 = share(0, 0.25);
  const n = m.grains.length, pct = (k: number, of = n) => r1((k / of) * 100);
  const lengths = whole.map((g) => g[0]), size = (f: (l: number) => boolean) => pct(lengths.filter(f).length, lengths.length);
  const length = avg(lengths), width = avg(whole.map((g) => g[1]));
  return {
    grainCount: n, pxPerMm: r1(m.pxPerMm!), touching: m.touching, cut: m.cut, avgLengthMm: r1(length), avgWidthMm: r1(width), lwRatio: r1(length / width), typicalLengthMm: r1(typical),
    wholePct: pct(whole.length), headBrokenPct: pct(hb.length), b1Pct: pct(b1.length), b2Pct: pct(b2.length), b3Pct: pct(b3.length), brokenPct: pct(b1.length + b2.length + b3.length), headRicePct: pct(whole.length + hb.length),
    sizes: { extraLongPct: size((l) => l > 7), longPct: size((l) => l >= 6 && l <= 7), mediumPct: size((l) => l >= 5 && l < 6), shortPct: size((l) => l < 5) },
    counts: { whole: whole.length, headBroken: hb.length, b1: b1.length, b2: b2.length, b3: b3.length },
  };
}

/** The measured figures, in the words the instructions to Claude expect. */
export function measurementText(m: Measurement, r: Results | null): string {
  if (!r) {
    return ['COMPUTER VISION PRE-MEASUREMENT: NO RULER DETECTED (no reliable measurement).', 'All size and breakage fields and all size_distribution percentages MUST be null. DO NOT estimate or guess any size values. Set ruler_present: false.',
      'Focus ONLY on what is visible without measurement: variety from shape (with reduced confidence), chalkiness, colour and defects, contrasting varieties, observations and conclusion.'].join('\n');
  }
  const list = (title: string, lo: number, hi: number) => {
    const g = m.grains.filter((x) => x[0] >= r.typicalLengthMm * lo && x[0] < r.typicalLengthMm * hi).slice(0, 300);
    return g.length ? `${title} (${g.length}):\n${g.map((x, i) => `  ${i + 1}. ${r1(x[0])}mm × ${r1(x[1])}mm  L/W:${r1(x[0] / x[1])}`).join('\n')}` : '';
  };
  return [
    'COMPUTER VISION PRE-MEASUREMENT (ruler calibrated):', `Ruler DETECTED. Calibration: ${r.pxPerMm} px/mm, set on the ruler by the user. Treat all measurements below as ground truth.`,
    'Measurement method: length = length of the grain\'s middle line, so curved and diagonal grains are measured correctly. Width = thickest part of the grain.',
    `Grains measured: ${r.grainCount} total. Left out: ${r.touching} touching, ${r.cut} cut by the edge.`, list('ALL WHOLE GRAINS, use for variety identification', 0.85, Infinity), list('HEAD-BROKEN grains', 0.65, 0.85), list('B1 BROKEN grains', 0.5, 0.65), list('B2+B3 BROKEN grains', 0, 0.5),
    `AGGREGATES (WHOLE grains only): avg length ${r.avgLengthMm}mm, avg width ${r.avgWidthMm}mm, L/W ratio ${r.lwRatio}. USE THESE FOR VARIETY ID. Broken grains MUST NOT influence variety ID.`,
    `BREAKAGE: whole ${r.wholePct}%, head broken ${r.headBrokenPct}%, B1 ${r.b1Pct}%, B2 ${r.b2Pct}%, B3 ${r.b3Pct}%, total broken (B1+B2+B3) ${r.brokenPct}%.`,
    'IMPORTANT: All numeric measurement fields will be overwritten with these values. Focus on: 1. variety, 2. chalkiness, 3. colour and defects, 4. contrasting varieties, 5. observations and conclusion.',
  ].filter(Boolean).join('\n');
}

/** Repairs the small JSON slips v21 allowed for (stray line breaks, unescaped quotes), then reads the answer. */
export function readAnswer(text: string): any {
  const from = text.indexOf('{'), to = text.lastIndexOf('}');
  if (from < 0 || to < from) throw new Error('no JSON in the answer');
  const s = text.slice(from, to + 1);
  try { return JSON.parse(s); } catch { /* repair below */ }
  let out = '', inside = false, escaped = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (escaped) { out += '"\\/bfnrtu'.includes(ch) ? ch : `\\${ch}`; escaped = false; continue; }
    if (ch === '\\' && inside) { out += ch; escaped = true; continue; }
    if (ch === '"') {
      if (!inside) { out += ch; inside = true; continue; }
      const next = s.slice(i + 1).trimStart()[0] ?? '';
      if (next === '' || ',:}]'.includes(next)) { out += ch; inside = false; } else out += '\\"';
      continue;
    }
    if (inside && ch < ' ') { out += ch === '\n' ? '\\n' : ch === '\t' ? '\\t' : ''; continue; }
    out += ch;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1').replace(/:\s*(undefined|NaN|-?Infinity)\b/g, ':null'));
}

/** Keeps only known fields, with sensible limits. Sizes and breakage guessed by Claude are never kept. */
export function cleanAssessment(a: any, paddy: boolean) {
  const pct = (v: any) => { const n = typeof v === 'string' && v.trim() ? Number(v) : v; return between(n, 0, 100) ? r1(n) : null; };
  const text = (v: any, max = 200) => { const t = typeof v === 'string' ? v.trim() : ''; return t && !/^(cannot determine|none detected|n\/a|null)$/i.test(t) ? t.slice(0, max) : null; };
  const list = (v: any) => (Array.isArray(v) ? v.map((x) => text(typeof x === 'string' ? x : x?.name, 80)).filter(Boolean).slice(0, 6) : []);
  const colours = (Array.isArray(a?.color_analysis?.color_distribution) ? a.color_analysis.color_distribution : []).map((c: any) => ({ label: text(c?.label ?? c?.color ?? c?.name, 60), pct: pct(c?.percentage ?? c?.pct) })).filter((c: any) => c.label && c.pct !== null).slice(0, 8) as { label: string; pct: number }[];
  const other = a?.contrasting_variety?.detected === true ? [a.contrasting_variety.basmati_admix, a.contrasting_variety.non_basmati_admix].map((x, i) => ({ kind: i ? 'Non-Basmati' : 'Basmati', name: text(x?.name, 80), pct: pct(x?.estimated_pct), cues: text(x?.visual_cues, 300) })).filter((x) => x.name) : [];
  return {
    imageQuality: text(a?.image_quality, 40),
    variety: { name: text(a?.variety?.name, 120), confidence: text(a?.variety?.confidence, 20), reasoning: text(a?.variety?.reasoning, 1200), alternatives: list(a?.variety?.alternatives), sameLookAs: text(a?.variety?.visually_indistinguishable_from, 200), confidenceReason: text(a?.variety?.confidence_reason, 400), category: text(a?.variety?.category, 80), origin: text(a?.variety?.origin, 80) },
    mainVariety: { name: text(a?.main_variety?.name, 120), pct: pct(a?.main_variety?.estimated_pct), basis: text(a?.main_variety?.basis, 300) },
    otherVarieties: other, otherVarietiesNote: text(a?.contrasting_variety?.admix_note, 400),
    deadPct: pct(a?.dead_grain_pct), paddyHuskPct: pct(a?.paddy_husk_pct), admixturePct: pct(a?.admixture_total_pct), colours, cannotAssess: (Array.isArray(a?.missing_parameters) ? a.missing_parameters : []).map((x: any) => text(x, 80)).filter(Boolean).slice(0, 15) as string[],
    moistureEstimate: a?.moisture_visual_estimated === true && pct(a?.moisture_visual_estimate_pct) !== null ? { pct: pct(a.moisture_visual_estimate_pct), confidence: text(a?.moisture_visual_confidence, 20), cues: text(a?.moisture_visual_cues, 300) } : null,
    chalkyPct: pct(a?.chalky_pct), chalkType: text(a?.chalk_type, 60), damagedPct: pct(a?.damaged_pct), discolouredPct: pct(a?.discolored_pct), yellowPct: pct(a?.yellow_grain_pct), immaturePct: pct(a?.immature_pct), foreignMatterPct: pct(a?.foreign_matter_pct),
    millingDegree: text(a?.milling_degree, 60), whiteness: pct(a?.whiteness_index), uniformity: pct(a?.uniformity_score), shape: text(a?.curvature, 60), surface: text(a?.surface_texture, 60), colour: text(a?.color_analysis?.dominant_color, 80), colourNote: text(a?.color_analysis?.color_note, 400),
    paddy: paddy && a?.paddy_specific ? { huskColour: text(a.paddy_specific.husk_color, 60), huskCondition: text(a.paddy_specific.husk_integrity, 60), filledPct: pct(a.paddy_specific.filled_grain_est_pct), unfilledPct: pct(a.paddy_specific.unfilled_grain_est_pct), greenPct: pct(a.paddy_specific.green_immature_pct), otherMatterPct: pct(a.paddy_specific.non_paddy_contaminant_pct) } : null,
    observations: text(a?.observations, 2000), conclusion: text(a?.conclusion, 2000),
  };
}
export type Assessment = ReturnType<typeof cleanAssessment>;

/** Claude's view of price and market. Kept only beside a real score, and always shown as an opinion, never as a grade. */
export type Opinion = { priceTier: string | null; market: string | null; tipBrokenPct: number | null };
export function opinionOf(a: any, scored: boolean): Opinion | null {
  if (!scored) return null;
  const text = (v: any) => (typeof v === 'string' && v.trim() && !/^(cannot determine|n\/a|null|none)$/i.test(v.trim()) ? v.trim().slice(0, 120) : null);
  return { priceTier: text(a?.price_tier), market: text(a?.export_grade?.market_suitability), tipBrokenPct: between(a?.tip_broken_pct, 0, 100) ? r1(a.tip_broken_pct) : null };
}

export type Check = { level: 'PASS' | 'WARN' | 'FAIL'; text: string };
/** The original's validation list, worked out from the saved figures. */
export function checksOf(r: Results | null, a: Partial<Assessment>, moistureStated = false): { overall: Check['level']; items: Check[] } {
  const items: Check[] = [], add = (level: Check['level'], text: string) => items.push({ level, text });
  if (r) {
    add('PASS', 'Measured with a ruler in the photo.');
    const near = (x: number, y: number, by: number) => Math.abs(x - y) <= by, sum = r.wholePct + r.headBrokenPct + r.b1Pct + r.b2Pct + r.b3Pct;
    add(near(sum, 100, 1) ? 'PASS' : 'FAIL', `The five grain groups add up to ${r1(sum)}%.`);
    add(near(r.b1Pct + r.b2Pct + r.b3Pct, r.brokenPct, 0.5) && near(r.wholePct + r.headBrokenPct, r.headRicePct, 0.5) ? 'PASS' : 'WARN', 'Total broken and head rice match the grain groups.');
    add(near(r.avgLengthMm / r.avgWidthMm, r.lwRatio, 0.3) ? 'PASS' : 'WARN', 'Length to width matches the average length and width.');
  } else add('WARN', 'The grains were not measured, so sizes and broken grains are not given.');
  for (const [v, lo, hi, name, unit] of [[r?.brokenPct, 0, 60, 'Broken', '%'], [a.chalkyPct, 0, 80, 'Chalky', '%'], [a.damagedPct, 0, 30, 'Damaged', '%'], [a.foreignMatterPct, 0, 10, 'Foreign matter', '%'], [a.whiteness, 20, 100, 'Whiteness', ''], [r?.avgLengthMm, 3, 12, 'Average length', ' mm'], [r?.avgWidthMm, 1, 5, 'Average width', ' mm'], [r?.lwRatio, 1, 7, 'Length to width', '']] as [number | null | undefined, number, number, string, string][]) {
    if (v === null || v === undefined) continue;
    if (v < lo || v > hi) add('FAIL', `${name}: ${v}${unit} is outside the usual range, ${lo} to ${hi}${unit}.`); else add('PASS', `${name}: ${v}${unit} is within the usual range.`);
  }
  const name = a.variety?.name ?? '', v = name.toLowerCase();
  if (r && /japonica|arborio/.test(v) && r.lwRatio > 3) add('FAIL', `${name} does not fit a length to width of ${r.lwRatio}. It is usually below 2.5.`);
  if (r && v.includes('1121') && !v.includes('1885') && r.avgLengthMm < 7.5) add('FAIL', `${name} does not fit an average length of ${r.avgLengthMm} mm. It is usually above 7.5 mm.`);
  if (a.moistureEstimate && !moistureStated) add('WARN', `The moisture of ${a.moistureEstimate.pct}% is a guess by eye. Use a moisture meter.`);
  const rank = { FAIL: 0, WARN: 1, PASS: 2 };
  items.sort((x, y) => rank[x.level] - rank[y.level]);
  return { overall: items[0].level, items };
}

/** Length and shape names by the limits in the owner's instructions, for husked rice only. */
export const lengthName = (r: Results) => (r.avgLengthMm > 7 ? 'Extra long' : r.avgLengthMm >= 6 ? 'Long' : r.avgLengthMm > 5 ? 'Medium' : 'Short');
export const shapeName = (r: Results) => (r.lwRatio > 3 ? 'Slender' : r.lwRatio > 2 ? 'Medium' : r.lwRatio > 1 ? 'Bold' : 'Round');
/** typical: wholeLength() of all the grains, not the rounded figure, so every grain lands in the group it was counted in. */
export const grainGroup = (length: number, typical: number) => { const s = length / typical; return s >= 0.85 ? 'Whole' : s >= 0.65 ? 'Head broken' : s >= 0.5 ? 'B1' : s >= 0.25 ? 'B2' : 'B3'; };

/** v21's scoring. Needs measured breakage and a view on chalky and damaged grains; otherwise there is no score. */
export function scoreOf(r: Results | null, a: Assessment): { score: number; grade: string; basis: string[] } | null {
  if (!r || a.chalkyPct === null || a.damagedPct === null) return null;
  const basis: string[] = []; let score = 100;
  const take = (name: string, v: number) => { if (v) { score += v; basis.push(`${name} ${v > 0 ? '+' : ''}${r1(v)}`); } };
  take('Broken', -Math.max(0, r.brokenPct - 5) * 1.5); take('Head broken', -Math.max(0, r.headBrokenPct - 2) * 0.5); take('Chalky', -Math.max(0, a.chalkyPct - 2) * 0.5); take('Damaged', -a.damagedPct * 2);
  take('Immature', -(a.immaturePct ?? 0) * 1.5); take('Foreign matter', -(a.foreignMatterPct ?? 0) * 20);
  take('Other varieties', -Math.floor(a.otherVarieties.reduce((s, v) => s + (v.pct ?? 0), 0) / 5) * 5);
  if (a.uniformity !== null) take('Uniformity', a.uniformity >= 85 ? 3 : a.uniformity <= 60 ? -5 : 0);
  take('Head rice', r.headRicePct >= 65 ? 3 : 0);
  if (a.immaturePct === null) basis.push('Immature grains not assessed');
  if (a.foreignMatterPct === null) basis.push('Foreign matter not assessed');
  score = Math.max(0, Math.min(100, Math.round(score)));
  const grade = score >= 90 ? 'A — Premium Export' : score >= 75 ? 'B — Standard Export' : score >= 60 ? 'C — Domestic Premium' : score >= 45 ? 'D — Domestic Standard' : 'Reject / Feed Grade';
  return { score, grade, basis };
}

/** Removes hidden details such as location from a JPEG (EXIF, XMP, comments), keeping the picture unchanged. */
export function stripJpeg(b: Buffer): Buffer {
  const parts = [b.subarray(0, 2)]; let i = 2;
  while (i + 4 <= b.length && b[i] === 0xff) {
    const marker = b[i + 1];
    if (marker === 0xff) { i++; continue; }
    if (marker === 0xda) break; // the picture itself starts here
    const size = b.readUInt16BE(i + 2) + 2;
    const hidden = (marker >= 0xe1 && marker <= 0xef && marker !== 0xee) || marker === 0xfe;
    if (!hidden) parts.push(b.subarray(i, i + size));
    i += size;
  }
  parts.push(b.subarray(i));
  return Buffer.concat(parts);
}
