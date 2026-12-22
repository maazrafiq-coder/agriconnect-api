// Category slugs that map onto a differently named crop-catalogue category.
const CROP_CATEGORY_ALIASES: Record<string, string> = { paddy: 'rice', 'rice-paddy': 'rice', basmati: 'rice' };
export function cropCategoryFor(slug: string | null | undefined, hasRiceDetails = false): string | null {
  if (hasRiceDetails) return 'rice';
  const s = (slug || '').trim().toLowerCase();
  return CROP_CATEGORY_ALIASES[s] ?? (s || null);
}
