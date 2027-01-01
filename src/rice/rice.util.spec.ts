import { ConfigService } from '@nestjs/config';
import { createServer, Server } from 'http';
import { createHash } from 'crypto';
import { AnalysisError, RiceClaudeService } from './rice-claude.service';
import { buildSystem } from './rice-prompt';
import { cleanAssessment, Measurement, measurementText, readAnswer, readMeasurement, scoreOf, stripJpeg, workOut } from './rice.util';

const grains = (...sets: [number, number, number][]) => sets.flatMap(([n, l, w]) => Array.from({ length: n }, () => [l, w] as [number, number]));
const measured = (g: [number, number][]): Measurement => ({ ok: true, pxPerMm: 12, grains: g, touching: 3, cut: 2 });
const failed: Measurement = { ok: false, reason: 'Too few grains', pxPerMm: null, grains: [], touching: 0, cut: 0 };
const seen = (x: any = {}) => cleanAssessment({ is_rice: true, chalky_pct: 1, damaged_pct: 0, immature_pct: 0, foreign_matter_pct: 0, ...x }, false);

describe('figures from the measured grains', () => {
  it('sorts grains by share of the whole length and counts B2 and B3 separately', () => {
    const r = workOut(measured(grains([70, 7.2, 1.8], [10, 5.4, 1.8], [8, 4, 1.8], [10, 2.5, 1.8], [2, 1.5, 1.4])))!;
    expect(r).toMatchObject({ grainCount: 100, avgLengthMm: 7.2, avgWidthMm: 1.8, lwRatio: 4, wholePct: 70, headBrokenPct: 10, b1Pct: 8, b2Pct: 10, b3Pct: 2, brokenPct: 20, headRicePct: 80 });
    expect(r.sizes).toEqual({ extraLongPct: 100, longPct: 0, mediumPct: 0, shortPct: 0 });
  });
  it('still finds the whole length when most grains are broken', () => expect(workOut(measured(grains([40, 7.2, 1.8], [60, 2.9, 1.8])))).toMatchObject({ typicalLengthMm: 7.2, brokenPct: 60 }));
  it.each([['nothing was measured', failed], ['there are too few grains', measured(grains([19, 7.2, 1.8]))], ['the size is impossible', measured(grains([30, 20, 3]))]])('gives nothing when %s', (_, m) => expect(workOut(m)).toBeNull());

  it.each([
    ['text', 'x'], ['no scale', JSON.stringify({ ok: true, grains: grains([30, 7, 2]) })], ['an impossible grain', JSON.stringify(measured([...grains([30, 7, 2]), [99, 2]]))], ['a wrong shape', JSON.stringify(measured([...grains([30, 7, 2]), ['7', 2] as any]))],
    ['too few grains', JSON.stringify(measured(grains([5, 7, 2])))], ['far too many grains', JSON.stringify(measured(grains([3001, 7, 2])))],
  ])('refuses a measurement with %s', (_, raw) => expect(() => readMeasurement(raw)).toThrow(/measurement/));
  it('drops grains sent with a failed measurement', () => expect(readMeasurement(JSON.stringify({ ...failed, grains: grains([30, 7, 2]) })).grains).toEqual([]));
});

describe('score', () => {
  const good = workOut(measured(grains([95, 7.2, 1.8], [5, 3, 1.8])));
  it("follows the original's deductions", () => {
    const r = workOut(measured(grains([70, 7.2, 1.8], [10, 5.4, 1.8], [20, 3, 1.8])));
    // 100 - (20-5)*1.5 - (10-2)*0.5 - (6-2)*0.5 - 1*2 + 3 for head rice = 72.5
    expect(scoreOf(r, seen({ chalky_pct: 6, damaged_pct: 1 }))).toMatchObject({ score: 73, grade: 'C — Domestic Premium' });
    expect(scoreOf(good, seen())!.grade).toBe('A — Premium Export');
  });
  // The original gave 100 and "Premium Export" here.
  it('gives no score or grade without a measurement', () => expect(scoreOf(workOut(failed), seen())).toBeNull());
  it('gives no score when damage or chalkiness was not assessed', () => { expect(scoreOf(good, seen({ damaged_pct: null }))).toBeNull(); expect(scoreOf(good, seen({ chalky_pct: undefined }))).toBeNull(); });
});

describe("Claude's answer", () => {
  it('never keeps sizes, breakage, scores or grades that Claude guessed', () => {
    const a = JSON.stringify(seen({ avg_grain_length_mm: 8.8, broken_pct: 1, quality_score: 99, quality_grade: 'A — Premium Export', price_tier: 'Top', individual_grains: [{ length_mm: 8.8 }] }));
    expect(a).not.toMatch(/8\.8|99|Premium|Top/);
  });
  it('drops impossible and unknown values', () => {
    expect(cleanAssessment({ chalky_pct: 140, damaged_pct: '2.5', foreign_matter_pct: 'some', variety: { name: 'Cannot determine' }, extra: 1, contrasting_variety: { detected: false, basmati_admix: { name: 'X', estimated_pct: 5 } } }, false)).toMatchObject({ chalkyPct: null, damagedPct: 2.5, foreignMatterPct: null, variety: { name: null }, otherVarieties: [], paddy: null });
    expect(cleanAssessment(null, true).observations).toBeNull();
  });
  it('reads answers with the usual small slips', () => {
    expect(readAnswer('```json\n{"a": "say "hi" now", "b": NaN, "c": [1,],}\n```')).toEqual({ a: 'say "hi" now', b: null, c: [1] });
    expect(readAnswer('{"a":"one\ntwo"}')).toEqual({ a: 'one\ntwo' });
    expect(() => readAnswer('Sorry, no.')).toThrow();
  });
  it('tells Claude not to guess sizes when measuring failed', () => { expect(measurementText(failed, null)).toMatch(/NO RULER DETECTED[\s\S]*DO NOT estimate/); });
});

it("keeps the owner's instructions word for word", () => {
  const sum = (t: any) => createHash('sha256').update(buildSystem(t)).digest('hex');
  expect(sum('milled_rice')).toBe('f9fb4b4b7d36431cc37aef4ea20d1ca72c2f6cfc5cad850ff6cc0ca8e1e319f3');
  expect(sum('brown_rice')).toBe('fa47398e0b70c3dec141f6161dfec3c3e761587e7e39736b2b059a3b7ca2d7c3');
  expect(sum('paddy')).toBe('581c55f5b96111f966b457f02b11a7ed7c6949c209dc7d1a6723019ced96e648');
});

it('removes location and other hidden details from a photo and keeps the picture', () => {
  const seg = (m: number, text: string) => { const d = Buffer.from(text); const h = Buffer.from([0xff, m, 0, 0]); h.writeUInt16BE(d.length + 2, 2); return Buffer.concat([h, d]); };
  const picture = Buffer.from([0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9]);
  const out = stripJpeg(Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe0, 'JFIF'), seg(0xe1, 'Exif GPS 31.52,74.35'), seg(0xfe, 'comment'), seg(0xdb, 'table'), picture]));
  expect(out.toString('latin1')).not.toMatch(/GPS|comment/);
  expect(out.toString('latin1')).toMatch(/JFIF[\s\S]*table/);
  expect(out.subarray(-picture.length)).toEqual(picture);
});

describe('calling Claude (local stand-in server)', () => {
  let server: Server, next: { status?: number; stop?: string; text?: string }, got: { headers: any; body: any }[] = [], old: string | undefined;
  const service = (env: Record<string, string> = {}) => new RiceClaudeService({ get: (k: string) => ({ ANTHROPIC_API_KEY: 'test-key', ...env })[k] } as unknown as ConfigService);
  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = ''; req.on('data', (c) => (raw += c)); req.on('end', () => {
        got.push({ headers: req.headers, body: JSON.parse(raw) });
        if (next.status) { res.writeHead(next.status, { 'content-type': 'application/json', 'x-should-retry': 'false' }); res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'secret detail' } })); return; }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const send = (type: string, d: any) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
        send('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, cache_read_input_tokens: 900, output_tokens: 1 } } });
        send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }); send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: next.text ?? '{"is_rice":true}' } }); send('content_block_stop', { index: 0 });
        send('message_delta', { delta: { stop_reason: next.stop ?? 'end_turn', stop_sequence: null }, usage: { output_tokens: 50 } }); send('message_stop', {}); res.end();
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    old = process.env.ANTHROPIC_BASE_URL; process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as any).port}`;
  });
  afterAll(async () => { if (old === undefined) delete process.env.ANTHROPIC_BASE_URL; else process.env.ANTHROPIC_BASE_URL = old; await new Promise((r) => server.close(r)); });
  beforeEach(() => { next = {}; got = []; });
  const run = (s = service()) => s.analyse(Buffer.from('jpg'), 'paddy', 'MEASURED');

  it('sends the photo, the measurements and the original settings', async () => {
    await expect(run()).resolves.toEqual({ answer: { is_rice: true }, model: 'claude-sonnet-4-6', inputTokens: 1000, outputTokens: 50 });
    const { headers, body } = got[0];
    expect(headers['anthropic-version']).toBe('2023-06-01');
    expect(body).toMatchObject({ model: 'claude-sonnet-4-6', temperature: 0, max_tokens: 16000 });
    expect(body.system[0].text).toBe(buildSystem('paddy'));
    expect(body.messages[0].content[0].source).toEqual({ type: 'base64', media_type: 'image/jpeg', data: Buffer.from('jpg').toString('base64') });
    expect(body.messages[0].content[1].text).toMatch(/^MEASURED/);
  });
  it('leaves temperature out for any other model', async () => {
    await run(service({ RICE_ANALYZER_MODEL: 'claude-opus-5-6' }));
    expect(got[0].body).not.toHaveProperty('temperature');
    expect(got[0].headers['anthropic-version']).not.toBe('2023-06-01');
  });
  it.each([
    ['the service fails', { status: 500 }, true, /not available/], ['the key is refused', { status: 401 }, true, /not available/], ['the photo is refused', { stop: 'refusal' }, false, /could not be analysed/], ['the answer is cut off', { stop: 'max_tokens' }, true, /not completed/], ['the answer is not readable', { text: 'Sorry' }, true, /not completed/],
  ])('says so plainly when %s', async (_, reply, ours, message) => {
    next = reply;
    const e = await run().catch((x) => x);
    expect(e).toBeInstanceOf(AnalysisError);
    expect(e).toMatchObject({ ours, message: expect.stringMatching(message) });
    expect(e.message).not.toMatch(/secret|test-key/);
  });
  it('refuses without a key and sends nothing', async () => { await expect(run(service({ ANTHROPIC_API_KEY: ' ' }))).rejects.toThrow(/not available/); expect(got).toHaveLength(0); });
});
