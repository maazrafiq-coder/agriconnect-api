import { inflateSync } from 'zlib';
import { unzip } from '../../test/helpers/unzip';
import { compare, comparePdf, compareXlsx, reportData, reportPdf, reportXlsx } from './rice-report';
import { checksOf, cleanAssessment, DISCLAIMER, Measurement, opinionOf, scoreOf, workOut } from './rice.util';

const grains = [...Array(80).fill([7.2, 1.8]), ...Array(8).fill([5.4, 1.8]), ...Array(5).fill([4, 1.8]), ...Array(5).fill([2.5, 1.8]), ...Array(2).fill([1.5, 1.4])] as [number, number][];
const answer = {
  is_rice: true, image_quality: 'Good', chalky_pct: 3, damaged_pct: 1, yellow_grain_pct: 0.5, dead_grain_pct: 0.2, paddy_husk_pct: 0, admixture_total_pct: 4, tip_broken_pct: 2, whiteness_index: 70, uniformity_score: 80, milling_degree: 'Well-milled', foreign_matter_pct: 0, immature_pct: 0,
  moisture_visual_estimated: true, moisture_visual_estimate_pct: 13, moisture_visual_confidence: 'Low', color_analysis: { dominant_color: 'White', color_distribution: [{ label: 'White', percentage: 95 }, { label: 'Cream', percentage: 5 }] },
  variety: { name: 'Super Kernel Basmati', confidence: 'Medium', category: 'Basmati', origin: 'Pakistan', reasoning: 'Slender.' }, main_variety: { name: 'Super Kernel Basmati', estimated_pct: 96, basis: 'Shape' },
  contrasting_variety: { detected: true, basmati_admix: { name: 'None detected' }, non_basmati_admix: { name: 'PK 386', estimated_pct: 4, visual_cues: 'Bolder' } }, missing_parameters: ['Aroma', 'Amylose'], price_tier: 'Premium', export_grade: { market_suitability: 'Gulf', fssai: 'Grade A', codex: 'Extra' }, observations: 'Clean.', conclusion: 'Good sample.',
};
function makeScan(x: any = {}, a: any = {}, g: [number, number][] | null = grains): any {
  const m: Measurement = g ? { ok: true, pxPerMm: 12, grains: g, touching: 2, cut: 1 } : { ok: false, reason: 'No ruler.', pxPerMm: null, grains: [], touching: 0, cut: 0 }, results = workOut(m), raw = { ...answer, ...a }, assessment = cleanAssessment(raw, x.sampleType === 'PADDY'), graded = scoreOf(results, assessment);
  return { id: 'i', scanNumber: 'RSC-2027-000001', userId: 'u', sampleType: 'MILLED_RICE', sampleReference: 'PRIVATE-REF', variety: 'Super', moisturePct: null, createdAt: new Date('2027-01-01T10:00:00Z'), completedAt: new Date(), measurement: m, results, assessment: { ...assessment, scoreBasis: graded?.basis ?? null, opinion: opinionOf(raw, !!graded) }, score: graded?.score ?? null, grade: graded?.grade ?? null, ...x };
}
const own = { reference: 'PRIVATE-REF', name: 'Test Owner', phone: '+920000000001', grains };
/** The words drawn in a PDF. */
const words = (b: Buffer) => {
  let out = '', at = 0;
  while ((at = b.indexOf('stream\n', at)) > 0) { const from = at + 7, to = b.indexOf('endstream', from); try { out += inflateSync(b.subarray(from, to)).toString('latin1'); } catch { /* not text */ } at = to + 9; }
  return [...out.matchAll(/\[([^\]]*)\] TJ/g)].map((m) => [...m[1].matchAll(/<([0-9a-f]+)>/g)].map((h) => Buffer.from(h[1], 'hex').toString('latin1')).join('')).join('\n');
};
const sheet = (b: Buffer, n = 1) => unzip(b)[`xl/worksheets/sheet${n}.xml`];

describe('inspection report', () => {
  it("has the original's sections in order, and says it is not a certificate", async () => {
    const t = words(await reportPdf(reportData(makeScan(), own))), at = ['SAMPLE INFORMATION', 'VALIDATION', 'VARIETY AND MEASUREMENT', 'MAIN AND OTHER VARIETIES', 'QUALITY', 'PRICE AND MARKET', 'BROKEN GRAINS', 'DEFECTS', 'SIZE OF WHOLE GRAINS', 'COLOUR', 'CANNOT BE JUDGED', 'OBSERVATIONS AND CONCLUSION'].map((x) => t.indexOf(x));
    expect(at.every((x) => x >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    for (const x of [DISCLAIMER, 'Test Owner', 'PRIVATE-REF', 'PK 386', 'Head broken (65 to 84%)', "Claude's opinion", 'Aroma']) expect(t.replace(/\n/g, ' ')).toContain(x);
    expect(t).not.toMatch(/FSSAI|Codex|certified quality report/i);
  });
  it('keeps the reference, name, phone and grain sheet out of a buyer’s copy', async () => {
    const d = reportData(makeScan(), null), x = unzip(reportXlsx(d));
    expect(`${words(await reportPdf(d))}${Object.values(x).join('')}`).not.toMatch(/PRIVATE-REF|Test Owner|920000000001/);
    expect(x['xl/worksheets/sheet2.xml']).toBeUndefined();
  });
  it('gives no size, broken grains, score, price or market without a measurement', async () => {
    const d = reportData(makeScan({}, {}, null), { ...own, grains: [] }), t = words(await reportPdf(d)), x = sheet(reportXlsx(d));
    for (const y of [t, x]) { expect(y).toContain('Not measured'); expect(y).not.toMatch(/Premium|Gulf|Extra long|85% or more| mm</); }
    expect(d.scoreText).toMatch(/No score or grade/);
  });
  it('puts every figure and every grain in the Excel file', () => {
    const f = reportXlsx(reportData(makeScan(), own));
    expect(sheet(f)).toMatch(/Whole \(85% or more\), %<\/t><\/is><\/c><c r="B\d+" s="2"><v>80<\/v>/);
    expect(sheet(f, 2).match(/<row /g)).toHaveLength(grains.length + 3);
    expect(sheet(f, 2)).toContain('Head broken');
  });
  it('copes with very long answers, paddy, and scans saved before this format', async () => {
    const long = 'A long sentence about the sample. '.repeat(60);
    await expect(reportPdf(reportData(makeScan({ sampleType: 'PADDY' }, { observations: long, conclusion: long, paddy_specific: { husk_color: 'Golden', green_immature_pct: 2 } }), own))).resolves.toBeInstanceOf(Buffer);
    const old = makeScan(); for (const k of ['mainVariety', 'opinion', 'colours', 'cannotAssess', 'deadPct', 'moistureEstimate', 'otherVarietiesNote']) delete old.assessment[k];
    await expect(reportPdf(reportData(old, own))).resolves.toBeInstanceOf(Buffer);
    expect(reportXlsx(reportData(old, own)).length).toBeGreaterThan(1000);
  });
});

describe('validation', () => {
  const r = workOut({ ok: true, pxPerMm: 12, grains, touching: 0, cut: 0 }), seen = (x: any) => cleanAssessment({ ...answer, moisture_visual_estimated: false, ...x }, false);
  it('passes figures that fit together', () => expect(checksOf(r, seen({})).overall).toBe('PASS'));
  it('reports a variety that does not fit the size', () => { expect(checksOf(r, seen({ variety: { name: 'PB 1121' } })).items[0]).toMatchObject({ level: 'FAIL', text: expect.stringMatching(/1121.*7\.2 mm/) }); expect(checksOf(r, seen({ variety: { name: 'Japonica' } })).overall).toBe('FAIL'); });
  it('warns about figures outside the usual range, missing measurements and guessed moisture', () => {
    expect(checksOf(r, seen({ damaged_pct: 45 })).items[0].text).toMatch(/Damaged: 45%.*outside/);
    expect(checksOf(null, seen({}))).toMatchObject({ overall: 'WARN' });
    expect(checksOf(r, cleanAssessment(answer, false)).items[0].text).toMatch(/guess by eye/);
    expect(checksOf(r, cleanAssessment(answer, false), true).overall).toBe('PASS'); // the user gave a meter reading
  });
});

describe('comparison', () => {
  const best = (c: any, label: string) => c.rows.find((r: any) => r.label === label)?.best;
  it('marks the best figure, and never treats a missing figure as the best', () => {
    const c = compare([makeScan(), makeScan({}, { chalky_pct: 1 }, Array(50).fill([7.2, 1.8])), makeScan({}, { chalky_pct: null }, null)]);
    expect(best(c, 'Total broken, %')).toEqual([1]); expect(best(c, 'Chalky by eye, %')).toEqual([1]); expect(best(c, 'Average length, mm')).toEqual([]);
    expect(best(compare([makeScan(), makeScan()]), 'Total broken, %')).toEqual([]);
  });
  it('can be saved as PDF and Excel', async () => {
    const c = compare([makeScan(), makeScan({ scanNumber: 'RSC-2027-000002' })]);
    expect(words(await comparePdf(c))).toContain('RSC-2027-000002');
    expect(sheet(compareXlsx(c))).toContain('RSC-2027-000002');
  });
});
