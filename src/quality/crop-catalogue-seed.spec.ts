import { readFileSync } from 'fs';
import { join } from 'path';
import { DEFAULT_CROPS, DEFAULT_METRICS } from './quality-catalogue.data';
import { cropCategoryFor } from '../testing/crop-category.util';

const sql = readFileSync(join(__dirname, '../../prisma/migrations/20261219100000_seed_crop_catalogue/migration.sql'), 'utf8');

describe('crop catalogue seed migration', () => {
  it('is additive and re-runnable: only INSERT ... ON CONFLICT DO NOTHING, no UPDATE/DELETE/DROP', () => {
    expect(sql).not.toMatch(/\b(UPDATE|DELETE|DROP|TRUNCATE|ALTER)\b/i);
    const inserts = sql.match(/^INSERT INTO/gm)?.length ?? 0;
    expect(inserts).toBeGreaterThan(0);
    expect(sql.match(/ON CONFLICT DO NOTHING;/g)?.length).toBe(inserts);
  });

  it('contains every default crop, stage and metric from the catalogue data (no drift)', () => {
    for (const c of DEFAULT_CROPS) {
      expect(sql).toContain(`'${c.slug}'`);
      for (const s of c.stages) expect(sql).toContain(`'${s.replace(/'/g, "''")}'`);
    }
    for (const [slug] of DEFAULT_METRICS) expect(sql).toContain(`'${slug}'`);
    expect(sql.match(/INSERT INTO "crops"/g)?.length).toBe(DEFAULT_CROPS.length);
    expect(sql.match(/INSERT INTO "quality_metrics"/g)?.length).toBe(DEFAULT_METRICS.length);
    expect(sql.match(/INSERT INTO "crop_stages"/g)?.length).toBe(DEFAULT_CROPS.reduce((n, c) => n + c.stages.length, 0));
  });

  it('only references metric slugs that exist', () => {
    const known = new Set(DEFAULT_METRICS.map(m => m[0]));
    for (const c of DEFAULT_CROPS) for (const m of c.metrics) expect(known.has(m)).toBe(true);
  });
});

describe('crop catalogue covers the marketplace categories', () => {
  // category slugs created by prisma/seed.ts
  const withCrops = ['rice', 'paddy', 'wheat', 'maize', 'cotton', 'pulses', 'oil-seeds', 'fruits', 'vegetables'];
  it.each(withCrops)('category "%s" (any letter case) resolves to at least one crop', (cat) => {
    for (const variant of [cat, cat.toUpperCase(), ` ${cat} `]) {
      const key = cropCategoryFor(variant);
      expect(DEFAULT_CROPS.some(c => c.category === key)).toBe(true);
    }
  });
  it('a listing with rice details always resolves to Rice, even with an unexpected category', () => {
    expect(DEFAULT_CROPS.some(c => c.category === cropCategoryFor('Rice_1509', true))).toBe(true);
  });
  it('documents the categories that have no crop of their own (they fall back to the general list)', () => {
    for (const cat of ['sugarcane', 'livestock-feed', 'other']) {
      expect(DEFAULT_CROPS.some(c => c.category === cropCategoryFor(cat))).toBe(false);
    }
  });
});
