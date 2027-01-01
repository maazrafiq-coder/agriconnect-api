// Lab improvements M5 - who is involved in a buyer's test request, with a profile to open where there is one.
// profileId is null when that person has no public page (delisted, suspended, or a seller with no listings), so the
// screen shows a plain name instead of a broken link.
const uniq = (ids: any[]) => [...new Set(ids.filter(Boolean))] as string[];

// rows: a requester's own requests, read with sampleTransporter and transportRequests (SAMPLE_TRANSPORT).
export async function withParties(prisma: any, rows: any[]) {
  const booked = (r: any) => r.transportRequests?.[0];
  const carrier = (r: any) => (booked(r) ? booked(r).providerId : r.sampleTransporter?.userId);
  const ids = uniq(rows.flatMap((r) => [r.sellerId, r.agencyId, carrier(r)]));
  const missing = uniq(rows.filter((r) => !r.productSnapshot).map((r) => r.productId));
  const [people, products] = await Promise.all([
    ids.length ? prisma.user.findMany({
      where: { id: { in: ids } },
      select: {
        id: true, isActive: true, profile: { select: { fullName: true, businessName: true } }, _count: { select: { productsAsSeller: true } },
        testingAgencyProfile: { select: { name: true, isActive: true } }, transportProfile: { select: { companyName: true, isActive: true } },
      },
    }) : [],
    missing.length ? prisma.product.findMany({ where: { id: { in: missing } }, select: { id: true, name: true, category: true } }) : [],
  ]);
  const user = new Map<string, any>(people.map((p: any) => [p.id, p]));
  const product = new Map<string, any>(products.map((p: any) => [p.id, p]));

  return rows.map((r) => {
    const s = user.get(r.sellerId); const l = user.get(r.agencyId); const t = user.get(carrier(r));
    const tName = booked(r) ? booked(r).provider?.companyName : r.sampleTransporter?.companyName;
    const p = r.productSnapshot ? null : product.get(r.productId);
    return {
      ...r,
      ...(p && { productSnapshot: { name: p.name, category: p.category } }),
      parties: {
        // same condition as the public seller page: an account with at least one listing
        seller: r.sellerId ? { name: s?.profile?.businessName || s?.profile?.fullName || 'Seller', profileId: s?.isActive && s._count?.productsAsSeller > 0 ? r.sellerId : null } : null,
        laboratory: { name: l?.testingAgencyProfile?.name || r.agency?.name || 'Laboratory', profileId: l?.isActive && l.testingAgencyProfile?.isActive ? r.agencyId : null },
        transporter: tName ? { name: tName, profileId: t?.isActive && t.transportProfile?.isActive ? carrier(r) : null, preferred: !booked(r) } : null,
      },
    };
  });
}
