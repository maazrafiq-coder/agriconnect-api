// Milestone 6A — default crop / stage / metric catalogue.
// These are SUGGESTED metrics, not rigid standards: the administrator can edit,
// add, deactivate or re-assign any of them, and laboratories can propose more.
// Seeding is additive and never overwrites anything an administrator changed.

type M = [slug: string, name: string, type: 'QUANTITATIVE' | 'QUALITATIVE', unit: string | null, allowed?: string[]];

export const DEFAULT_METRICS: M[] = [
  ['moisture', 'Moisture', 'QUANTITATIVE', '%'],
  ['foreign-matter', 'Foreign Matter', 'QUANTITATIVE', '%'],
  ['damaged-grains', 'Damaged Grains', 'QUANTITATIVE', '%'],
  ['broken-grains', 'Broken Grains', 'QUANTITATIVE', '%'],
  ['grain-length', 'Grain Length', 'QUANTITATIVE', 'mm'],
  ['chalky-grains', 'Chalky Grains', 'QUANTITATIVE', '%'],
  ['milling-recovery', 'Milling Recovery', 'QUANTITATIVE', '%'],
  ['grain-colour', 'Grain Colour / Whiteness', 'QUALITATIVE', null, ['Excellent', 'Good', 'Fair', 'Poor']],
  ['aroma', 'Aroma', 'QUALITATIVE', null, ['Strong', 'Mild', 'None']],
  ['protein', 'Protein', 'QUANTITATIVE', '%'],
  ['gluten', 'Gluten', 'QUANTITATIVE', '%'],
  ['test-weight', 'Test Weight', 'QUANTITATIVE', 'kg/hl'],
  ['falling-number', 'Falling Number', 'QUANTITATIVE', 'seconds'],
  ['broken-kernels', 'Broken Kernels', 'QUANTITATIVE', '%'],
  ['damaged-kernels', 'Damaged Kernels', 'QUANTITATIVE', '%'],
  ['aflatoxin', 'Aflatoxin', 'QUANTITATIVE', 'ppb'],
  ['fibre-length', 'Fibre Length', 'QUANTITATIVE', 'mm'],
  ['micronaire', 'Micronaire', 'QUANTITATIVE', null],
  ['fibre-strength', 'Fibre Strength', 'QUANTITATIVE', 'g/tex'],
  ['uniformity-index', 'Uniformity Index', 'QUANTITATIVE', '%'],
  ['trash-content', 'Trash Content', 'QUANTITATIVE', '%'],
  ['colour-grade', 'Colour Grade', 'QUALITATIVE', null],
  ['oil-content', 'Oil Content', 'QUANTITATIVE', '%'],
  ['free-fatty-acid', 'Free Fatty Acid', 'QUANTITATIVE', '%'],
  ['seed-size', 'Seed Size', 'QUANTITATIVE', 'mm'],
  ['thousand-seed-weight', '1,000 Seed Weight', 'QUANTITATIVE', 'g'],
  ['broken-split-seeds', 'Broken / Split Seeds', 'QUANTITATIVE', '%'],
  ['damaged-seeds', 'Damaged Seeds', 'QUANTITATIVE', '%'],
  ['purity', 'Purity', 'QUANTITATIVE', '%'],
  ['fruit-weight', 'Fruit Weight', 'QUANTITATIVE', 'g'],
  ['fruit-size', 'Size / Diameter', 'QUANTITATIVE', 'mm'],
  ['brix', 'Brix', 'QUANTITATIVE', '°Bx'],
  ['firmness', 'Firmness', 'QUANTITATIVE', 'kgf'],
  ['maturity', 'Maturity / Ripeness', 'QUALITATIVE', null, ['Unripe', 'Mature', 'Ripe', 'Overripe']],
  ['defects', 'Defects', 'QUANTITATIVE', '%'],
  ['rotten-fruits', 'Rotten Fruits', 'QUANTITATIVE', '%'],
  ['juice-content', 'Juice Content', 'QUANTITATIVE', '%'],
  ['acidity', 'Acidity', 'QUANTITATIVE', '%'],
  ['tuber-size', 'Tuber Size', 'QUANTITATIVE', 'mm'],
  ['average-weight', 'Average Weight', 'QUANTITATIVE', 'g'],
  ['dry-matter', 'Dry Matter', 'QUANTITATIVE', '%'],
  ['starch-content', 'Starch Content', 'QUANTITATIVE', '%'],
  ['specific-gravity', 'Specific Gravity', 'QUANTITATIVE', null],
  ['defective-tubers', 'Defective Tubers', 'QUANTITATIVE', '%'],
  ['green-tubers', 'Green Tubers', 'QUANTITATIVE', '%'],
  ['bulb-size', 'Bulb Size', 'QUANTITATIVE', 'mm'],
  ['sprouting', 'Sprouting', 'QUANTITATIVE', '%'],
  ['pungency', 'Pungency', 'QUANTITATIVE', 'SHU'],
  ['colour-value', 'Colour Value', 'QUANTITATIVE', 'ASTA'],
  ['pesticide-residue', 'Pesticide Residue', 'QUALITATIVE', null, ['Within limits', 'Exceeds limits']],
];

// M2: what a lot certificate must include before the crop can be auctioned. A starting point; administrators can change it.
// Keep in step with the same list in the M2 migration, which marks crops that were seeded earlier.
const AUCTION_METRICS = ['moisture', 'foreign-matter', 'damaged-grains', 'broken-grains', 'broken-kernels', 'damaged-kernels', 'damaged-seeds', 'broken-split-seeds', 'trash-content', 'fibre-length'];
export const isAuctionRequired = (crop: string, metric: string) => AUCTION_METRICS.includes(metric) || (crop === 'rice' && metric === 'grain-length');

type C = { name: string; slug: string; group: string; category: string | null; stages: string[]; metrics: string[] };
const GRAIN = ['moisture', 'foreign-matter', 'damaged-grains', 'broken-grains'];
const OIL = ['moisture', 'oil-content', 'free-fatty-acid', 'foreign-matter', 'damaged-seeds', 'aflatoxin'];
const PULSE = ['moisture', 'seed-size', 'thousand-seed-weight', 'foreign-matter', 'broken-split-seeds', 'damaged-seeds', 'protein'];
const FRUIT = ['fruit-weight', 'fruit-size', 'brix', 'firmness', 'maturity', 'defects', 'rotten-fruits'];

export const DEFAULT_CROPS: C[] = [
  { name: 'Rice', slug: 'rice', group: 'CEREAL', category: 'rice', stages: ['Paddy', 'Brown rice', 'Milled white', 'White rice', 'Parboiled'],
    metrics: ['grain-length', 'moisture', 'broken-grains', 'foreign-matter', 'damaged-grains', 'chalky-grains', 'milling-recovery', 'grain-colour', 'aroma'] },
  { name: 'Wheat', slug: 'wheat', group: 'CEREAL', category: 'wheat', stages: ['Raw grain', 'Flour'],
    metrics: ['moisture', 'protein', 'gluten', 'test-weight', 'foreign-matter', 'damaged-grains', 'falling-number'] },
  { name: 'Maize / Corn', slug: 'maize', group: 'CEREAL', category: 'maize', stages: ['Raw grain', 'Dried kernels'],
    metrics: ['moisture', 'broken-kernels', 'foreign-matter', 'damaged-kernels', 'aflatoxin', 'protein', 'test-weight'] },
  { name: 'Barley', slug: 'barley', group: 'CEREAL', category: null, stages: ['Raw grain', 'Malting grade'],
    metrics: [...GRAIN, 'protein', 'test-weight'] },
  { name: 'Cotton', slug: 'cotton', group: 'CASH_OILSEED', category: 'cotton', stages: ['Seed cotton (kapas)', 'Lint', 'Cotton seed'],
    metrics: ['fibre-length', 'micronaire', 'fibre-strength', 'uniformity-index', 'moisture', 'trash-content', 'colour-grade'] },
  { name: 'Mustard', slug: 'mustard', group: 'CASH_OILSEED', category: 'oil-seeds', stages: ['Seed', 'Crushed / meal'], metrics: OIL },
  { name: 'Sunflower', slug: 'sunflower', group: 'CASH_OILSEED', category: 'oil-seeds', stages: ['Seed', 'Hulled kernel'], metrics: OIL },
  { name: 'Soybean', slug: 'soybean', group: 'CASH_OILSEED', category: 'oil-seeds', stages: ['Seed', 'Meal'], metrics: [...OIL, 'protein'] },
  { name: 'Sesame', slug: 'sesame', group: 'CASH_OILSEED', category: 'oil-seeds', stages: ['Raw seed', 'Hulled'], metrics: OIL },
  { name: 'Groundnut', slug: 'groundnut', group: 'CASH_OILSEED', category: 'oil-seeds', stages: ['In shell', 'Kernel'], metrics: [...OIL, 'seed-size'] },
  { name: 'Chickpeas', slug: 'chickpeas', group: 'PULSE', category: 'pulses', stages: ['Whole', 'Split (dal)'], metrics: PULSE },
  { name: 'Lentils', slug: 'lentils', group: 'PULSE', category: 'pulses', stages: ['Whole', 'Split (dal)'], metrics: PULSE },
  { name: 'Mung Beans', slug: 'mung-beans', group: 'PULSE', category: 'pulses', stages: ['Whole', 'Split (dal)'], metrics: PULSE },
  { name: 'Mango', slug: 'mango', group: 'FRUIT', category: 'fruits', stages: ['Fresh', 'Pulp / processed'], metrics: FRUIT },
  { name: 'Kinnow / Citrus', slug: 'kinnow', group: 'FRUIT', category: 'fruits', stages: ['Fresh'], metrics: [...FRUIT, 'juice-content', 'acidity'] },
  { name: 'Apple', slug: 'apple', group: 'FRUIT', category: 'fruits', stages: ['Fresh'], metrics: FRUIT },
  { name: 'Pomegranate', slug: 'pomegranate', group: 'FRUIT', category: 'fruits', stages: ['Fresh', 'Arils'], metrics: [...FRUIT, 'juice-content'] },
  { name: 'Dates', slug: 'dates', group: 'FRUIT', category: 'fruits', stages: ['Fresh', 'Dried'], metrics: ['fruit-weight', 'fruit-size', 'moisture', 'brix', 'defects', 'rotten-fruits'] },
  { name: 'Potato', slug: 'potato', group: 'VEGETABLE', category: 'vegetables', stages: ['Fresh', 'Processing grade'],
    metrics: ['tuber-size', 'average-weight', 'dry-matter', 'starch-content', 'specific-gravity', 'defective-tubers', 'green-tubers'] },
  { name: 'Tomato', slug: 'tomato', group: 'VEGETABLE', category: 'vegetables', stages: ['Fresh', 'Paste / processed'],
    metrics: ['fruit-weight', 'fruit-size', 'brix', 'firmness', 'maturity', 'defects', 'rotten-fruits'] },
  { name: 'Onion', slug: 'onion', group: 'VEGETABLE', category: 'vegetables', stages: ['Fresh', 'Dehydrated'],
    metrics: ['bulb-size', 'moisture', 'dry-matter', 'sprouting', 'defects', 'rotten-fruits'] },
  { name: 'Garlic', slug: 'garlic', group: 'VEGETABLE', category: 'vegetables', stages: ['Fresh', 'Dehydrated'],
    metrics: ['bulb-size', 'moisture', 'dry-matter', 'sprouting', 'defects'] },
  { name: 'Chillies', slug: 'chillies', group: 'VEGETABLE', category: 'vegetables', stages: ['Fresh', 'Dried', 'Powder'],
    metrics: ['moisture', 'pungency', 'colour-value', 'aflatoxin', 'foreign-matter', 'pesticide-residue'] },
];
