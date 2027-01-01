// The thing being insured: stored goods, a booked shipment or a crop on a plot. Facts come from AgriConnect's own records, not
// from the applicant, and the same goods cannot be insured twice without both insurers allowing it.
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InsuranceCategory, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { StockService } from '../stock/stock.service';
import { Tx } from './insurance-core.service';
import { PlotDto, QuoteRequestDto } from './insurance.dto';
import { dateOnly, day, dec, isDuplicate, LIVE_POLICY, money, num, Place } from './insurance.util';

export type SubjectKey = { receiptId?: string | null; transportRequestId?: string | null; plotId?: string | null };
type Db = Tx | PrismaService;
export interface Subject { key: SubjectKey; commodity: string; capacity: Prisma.Decimal | null; places: Place[]; snapshot: Record<string, any>; referenceValue: Prisma.Decimal | null }

const receiptInclude = { warehouse: { select: { name: true, city: true, province: true, address: true, type: true, isVerified: true } } } as const;
const shipmentInclude = {
  provider: { select: { companyName: true, isVerified: true } },
  order: { select: { id: true, orderNumber: true, buyerId: true, sellerId: true, quantity: true, totalAmount: true, auctionAward: { select: { id: true, awardNumber: true } }, offer: { select: { product: { select: { name: true } } } } } },
} as const;

@Injectable()
export class InsuranceSubjectsService {
  constructor(private prisma: PrismaService, private stock: StockService, private settings: SettingsService) {}

  // ─── WHAT CAN BE INSURED ──────────────────────────────────────────────────
  private shipmentsOf(userId: string): Prisma.TransportRequestWhereInput {
    return { testingRequestId: null, OR: [{ requesterId: userId }, { order: { OR: [{ buyerId: userId }, { sellerId: userId }] } }] };
  }
  private shipmentView(t: any) {
    return {
      requestNumber: t.requestNumber, orderNumber: t.order?.orderNumber ?? null, awardNumber: t.order?.auctionAward?.awardNumber ?? null, commodity: t.commodity || t.order?.offer?.product?.name || t.cargoDescription || '',
      quantityTons: t.cargoWeightTons ?? null, orderValue: num(t.order?.totalAmount), origin: `${t.pickupLocation}, ${t.pickupCity}`, destination: `${t.deliveryLocation}, ${t.deliveryCity}`, transporter: t.provider?.companyName ?? null,
      transporterVerified: !!t.provider?.isVerified, vehicleType: t.vehicleType, vehicleRegNo: t.vehicleRegNo ?? null, pickupPlanned: t.agreedPickupAt ?? t.requiredDate ?? null, deliveryPlanned: t.estimatedArrival ?? t.deliveryDeadline ?? null,
    };
  }

  async options(userId: string, category: InsuranceCategory) {
    if (category === 'CROP') {
      const plots = await this.plots(userId);
      return plots.map((p) => ({ id: p.id, label: p.name, detail: `${p.areaAcres} acres, ${p.city}`, commodity: null, quantityTons: null, covers: [] as any[], ...p }));
    }
    if (category === 'TRANSPORT') {
      const rows = await this.prisma.transportRequest.findMany({ where: { ...this.shipmentsOf(userId), status: 'BOOKED' }, orderBy: { createdAt: 'desc' }, take: 100, include: shipmentInclude });
      return Promise.all(rows.map(async (t) => {
        const v = this.shipmentView(t);
        return { id: t.id, label: `${v.requestNumber}: ${t.pickupCity} to ${t.deliveryCity}`, detail: [v.commodity, v.quantityTons && `${v.quantityTons} tons`, v.transporter].filter(Boolean).join(', '), ...v, value: v.orderValue, covers: await this.covers(this.prisma, { transportRequestId: t.id }) };
      }));
    }
    const rows = await this.prisma.warehouseReceipt.findMany({ where: { ownerId: userId, status: { in: ['ACTIVE', 'UNDER_LIEN'] } }, orderBy: { createdAt: 'desc' }, take: 100, include: { ...receiptInclude, loanApplications: { where: { status: 'ACCEPTED', loan: { status: { in: ['AWAITING_DISBURSEMENT', 'DISBURSEMENT_PREPARED', 'ACTIVE', 'DEFAULTED'] } } }, select: { id: true, applicationNumber: true, institution: { select: { name: true } } } } } });
    const out = await Promise.all(rows.map(async (r) => {
      const [position, covers, price] = await Promise.all([this.stock.position(this.prisma, r.id), this.covers(this.prisma, { receiptId: r.id }), this.settings.getCommodityPricePerTon(r.commodity)]);
      const tons = +position.balance;
      return {
        id: r.id, label: `${r.receiptNumber}: ${r.commodity}`, detail: `${tons} tons at ${r.warehouse.name}, ${r.warehouse.city}`, receiptNumber: r.receiptNumber, commodity: r.commodity, quantityTons: tons, value: price ? +money(dec(tons).mul(price)) : null,
        storageEndsOn: r.expiryDate, covers, loans: r.loanApplications.map((a) => ({ id: a.id, applicationNumber: a.applicationNumber, bank: a.institution.name })),
      };
    }));
    return out.filter((r) => r.quantityTons > 0);
  }

  /** Reads and checks the linked record. `userId` must own it (stock, plot) or be a party to it (shipment). */
  async load(userId: string, dto: QuoteRequestDto): Promise<Subject> {
    if (dto.category === 'WAREHOUSE') {
      const r = await this.prisma.warehouseReceipt.findUnique({ where: { id: dto.subjectId }, include: receiptInclude });
      if (!r || r.ownerId !== userId) throw new NotFoundException('Warehouse receipt not found');
      if (!['ACTIVE', 'UNDER_LIEN'].includes(r.status)) throw new BadRequestException('This warehouse receipt is no longer active.');
      const { balance } = await this.stock.position(this.prisma, r.id);
      if (dec(dto.quantityTons).gt(balance)) throw new BadRequestException(`Only ${balance} tons are stored on this receipt.`);
      const pledge = await this.prisma.loanPledge.findFirst({ where: { receiptId: r.id, status: { not: 'RELEASED' } }, select: { application: { select: { institution: { select: { name: true } } } } } });
      return {
        key: { receiptId: r.id }, commodity: r.commodity, capacity: balance, places: [{ city: r.warehouse.city, province: r.warehouse.province }], referenceValue: await this.reference(r.commodity, dto.quantityTons),
        snapshot: { receiptNumber: r.receiptNumber, commodity: r.commodity, variety: r.variety, storedTons: +balance, warehouse: r.warehouse.name, warehouseType: r.warehouse.type, warehouseVerified: r.warehouse.isVerified, address: r.warehouse.address, city: r.warehouse.city, enteredOn: r.entryDate, storageEndsOn: r.expiryDate, pledgedTo: pledge?.application.institution.name ?? null },
      };
    }
    if (dto.category === 'TRANSPORT') {
      const t = await this.prisma.transportRequest.findFirst({ where: { id: dto.subjectId, ...this.shipmentsOf(userId) }, include: shipmentInclude });
      if (!t) throw new NotFoundException('Transport booking not found');
      if (t.status !== 'BOOKED') throw new BadRequestException(['REQUESTED', 'QUOTED'].includes(t.status) ? 'Agree the price with a transporter first, then insure the booking.' : 'These goods have already left, so cover can no longer start.');
      const v = this.shipmentView(t);
      if (v.quantityTons && dec(dto.quantityTons).gt(v.quantityTons)) throw new BadRequestException(`This booking is for ${v.quantityTons} tons.`);
      const commodity = v.commodity || dto.commodity?.trim();
      if (!commodity) throw new BadRequestException('Say which commodity is being transported.');
      return { key: { transportRequestId: t.id }, commodity, capacity: v.quantityTons == null ? null : dec(v.quantityTons), places: await this.provinces([t.pickupCity, t.deliveryCity]), snapshot: { ...v, commodity }, referenceValue: await this.reference(commodity, dto.quantityTons) };
    }
    const p = await this.prisma.farmPlot.findUnique({ where: { id: dto.subjectId } });
    if (!p || p.userId !== userId || !p.isActive) throw new NotFoundException('Farm plot not found');
    const commodity = dto.commodity?.trim();
    if (!commodity) throw new BadRequestException('Say which crop is on this plot.');
    if (!dto.details?.season || !dto.details.areaAcres) throw new BadRequestException('Enter the season and the area under this crop.');
    if (dec(dto.details.areaAcres).gt(p.areaAcres)) throw new BadRequestException(`This plot is ${p.areaAcres} acres.`);
    return {
      key: { plotId: p.id }, commodity, capacity: null, places: [{ city: p.city, province: p.province }], referenceValue: await this.reference(commodity, dto.quantityTons),
      snapshot: { plot: p.name, plotAcres: +p.areaAcres, village: p.village, city: p.city, province: p.province, gps: p.gps, tenure: p.tenure },
    };
  }

  private async reference(commodity: string, tons: number) {
    const price = await this.settings.getCommodityPricePerTon(commodity);
    return price ? money(dec(price).mul(tons)) : null;
  }
  private async provinces(cities: string[]): Promise<Place[]> {
    const rows = await this.prisma.city.findMany({ where: { OR: cities.map((name) => ({ name: { equals: name.trim(), mode: 'insensitive' as const } })) }, select: { name: true, province: true } });
    return cities.map((city) => { const hits = rows.filter((r) => r.name.toLowerCase() === city.trim().toLowerCase()); return { city, province: hits.length === 1 ? hits[0].province : null }; });
  }

  stockOf(db: Db, receiptId: string) { return this.stock.position(db, receiptId); }

  // ─── DUPLICATE COVER ──────────────────────────────────────────────────────
  /** Queues everything about one lot, shipment or plot, so two applications cannot both pass the check below. */
  async lock(tx: Tx, key: SubjectKey) {
    if (key.receiptId) await tx.$queryRaw`SELECT "id" FROM "warehouse_receipts" WHERE "id" = ${key.receiptId} FOR UPDATE`;
    else if (key.transportRequestId) await tx.$queryRaw`SELECT "id" FROM "transport_requests" WHERE "id" = ${key.transportRequestId} FOR UPDATE`;
    else await tx.$queryRaw`SELECT "id" FROM "farm_plots" WHERE "id" = ${key.plotId} FOR UPDATE`;
  }

  private where(key: SubjectKey) { return key.receiptId ? { receiptId: key.receiptId } : key.transportRequestId ? { transportRequestId: key.transportRequestId } : { plotId: key.plotId }; }

  /** Cover that is running or being arranged for the same goods, including the older insurance sold by warehouses. */
  async covers(db: Db, key: SubjectKey, period?: { from: Date; to: Date }, exceptPolicyId?: string, commodity?: string) {
    const rows = await db.insurancePolicy.findMany({
      where: { ...this.where(key), status: { in: LIVE_POLICY }, ...(exceptPolicyId && { id: { not: exceptPolicyId } }), ...(commodity && { commodity: { equals: commodity, mode: 'insensitive' as const } }), ...(period && { coverFrom: { lte: period.to }, coverTo: { gte: period.from } }) },
      select: { id: true, applicationNumber: true, status: true, quantityTons: true, coverFrom: true, coverTo: true, terms: true },
    });
    const list = rows.map((r) => ({ kind: 'POLICY', reference: r.applicationNumber, status: r.status as string, quantityTons: +r.quantityTons, coverFrom: r.coverFrom, coverTo: r.coverTo, allowsOtherCover: !!(r.terms as any)?.allowsOtherCover }));
    if (!key.receiptId) return list;
    const old = await db.storageInsurance.findUnique({ where: { receiptId: key.receiptId }, include: { receipt: { select: { quantityTons: true } } } });
    if (old && old.status === 'active' && dateOnly(old.endDate) >= dateOnly(period?.from ?? new Date()) && (!period || dateOnly(old.startDate) <= period.to)) {
      list.push({ kind: 'WAREHOUSE', reference: old.policyNumber, status: 'ACTIVE', quantityTons: old.receipt.quantityTons, coverFrom: old.startDate, coverTo: old.endDate, allowsOtherCover: false });
    }
    return list;
  }

  async assertNotCovered(db: Db, p: { key: SubjectKey; commodity: string; quantityTons: any; from: Date; to: Date; allows: boolean; exceptPolicyId?: string }) {
    const others = await this.covers(db, p.key, { from: p.from, to: p.to }, p.exceptPolicyId, p.key.plotId ? p.commodity : undefined);
    if (!others.length) return;
    let capacity: any = null;
    if (p.key.receiptId) capacity = (await this.stock.position(db, p.key.receiptId)).balance;
    else if (p.key.transportRequestId) capacity = (await db.transportRequest.findUniqueOrThrow({ where: { id: p.key.transportRequestId }, select: { cargoWeightTons: true } })).cargoWeightTons;
    if (isDuplicate(others, p.quantityTons, capacity, p.allows)) {
      const o = others[0];
      throw new BadRequestException(`These goods are already insured or being insured for this period (${o.reference}, ${day(o.coverFrom)} to ${day(o.coverTo)}). The same goods cannot be insured twice.`);
    }
  }

  /** Transport cover must start before the goods leave. */
  async assertNotDispatched(db: Db, key: SubjectKey) {
    if (!key.transportRequestId) return;
    const t = await db.transportRequest.findUniqueOrThrow({ where: { id: key.transportRequestId }, select: { status: true, pickedUpAt: true } });
    if (t.status === 'CANCELLED') throw new BadRequestException('This transport booking was cancelled.');
    if (t.pickedUpAt || t.status !== 'BOOKED') throw new BadRequestException('These goods have already left, so cover can no longer start.');
  }

  /** What AgriConnect's own records say happened, for the insurer who assesses a claim. */
  async records(key: SubjectKey) {
    if (key.receiptId) {
      const [position, r] = await Promise.all([this.stock.position(this.prisma, key.receiptId), this.prisma.warehouseReceipt.findUniqueOrThrow({ where: { id: key.receiptId }, select: { receiptNumber: true, status: true, movements: { orderBy: { createdAt: 'asc' }, select: { kind: true, quantityTons: true, createdAt: true } } } })]);
      return { receiptNumber: r.receiptNumber, status: r.status, storedTons: +position.balance, movements: r.movements.map((m) => ({ kind: m.kind, quantityTons: +m.quantityTons, at: m.createdAt })) };
    }
    if (key.transportRequestId) {
      const t = await this.prisma.transportRequest.findUniqueOrThrow({ where: { id: key.transportRequestId }, include: { provider: { select: { companyName: true } }, disputes: { select: { category: true, status: true, createdAt: true } } } as any }) as any;
      return { requestNumber: t.requestNumber, status: t.status, transporter: t.provider?.companyName ?? null, vehicleRegNo: t.vehicleRegNo, driverName: t.driverName, pickedUpAt: t.pickedUpAt, deliveredAt: t.deliveredAt, deliveredTons: t.deliveredQuantityTons, disputes: t.disputes };
    }
    return null;
  }

  // ─── FARM PLOTS ───────────────────────────────────────────────────────────
  async plots(userId: string) { return (await this.prisma.farmPlot.findMany({ where: { userId, isActive: true }, orderBy: { createdAt: 'desc' } })).map((p) => ({ ...p, areaAcres: +p.areaAcres })); }
  private plotData(dto: PlotDto) { return { name: dto.name.trim(), areaAcres: dto.areaAcres, village: dto.village?.trim() || null, city: dto.city.trim(), province: dto.province.trim(), gps: dto.gps?.trim() || null, tenure: dto.tenure }; }
  async addPlot(userId: string, dto: PlotDto) {
    if ((await this.prisma.farmPlot.count({ where: { userId, isActive: true } })) >= 50) throw new BadRequestException('You can keep up to 50 plots.');
    await this.prisma.farmPlot.create({ data: { ...this.plotData(dto), userId } });
    return this.plots(userId);
  }
  async changePlot(userId: string, id: string, data: PlotDto | { isActive: false }) {
    const plot = await this.prisma.farmPlot.findUnique({ where: { id } });
    if (!plot || plot.userId !== userId || !plot.isActive) throw new NotFoundException('Farm plot not found');
    if (await this.prisma.insurancePolicy.count({ where: { plotId: id, status: { in: LIVE_POLICY } } })) throw new BadRequestException('This plot is on a policy or application, so it cannot be changed now.');
    await this.prisma.farmPlot.update({ where: { id }, data: 'isActive' in data ? { isActive: false } : this.plotData(data) });
    return this.plots(userId);
  }
}
