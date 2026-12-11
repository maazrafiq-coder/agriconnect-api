export const slugify = (s: string) =>
  s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);

export const clean = (s?: string | null) => {
  const t = (s ?? '').replace(/\s+/g, ' ').trim();
  return t.length ? t : undefined;
};

// Qualitative metrics have no unit; quantitative may (micronaire is unitless).
export function normaliseMetricShape(valueType: string, unit?: string | null, allowed?: string[] | null) {
  if (valueType === 'QUALITATIVE') {
    const vals = Array.from(new Set((allowed ?? []).map((v) => clean(v)).filter(Boolean) as string[]));
    return { unit: null as string | null, allowedValues: vals };
  }
  return { unit: clean(unit) ?? null, allowedValues: [] as string[] };
}

// Fields a seller-facing or public response may carry for a metric. Never prices.
export const publicMetric = (m: any) => ({
  id: m.id, name: m.name, slug: m.slug, valueType: m.valueType, unit: m.unit,
  allowedValues: m.allowedValues ?? [], description: m.description ?? null,
});
