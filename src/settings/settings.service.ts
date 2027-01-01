// src/settings/settings.service.ts
//
// Admin-maintained platform configuration:
//   - platform_fee_pct  — the % AgriConnect keeps on each completed order
//   - commodity prices  — reference PKR/ton used to value warehouse receipts
//
// Both used to be hard-coded (1.5% and 38,000/ton for every commodity).
import { BadRequestException, Injectable } from '@nestjs/common';
import { recordAudit } from '../common/utils/audit.util';
import { PrismaService } from '../prisma/prisma.service';
import { parseAcceptanceFlag } from '../offers/order-acceptance.util';

export const DEFAULT_PLATFORM_FEE_PCT = 1.5;
const FEE_KEY = 'platform_fee_pct';
const ACCEPTANCE_KEY = 'order_acceptance_required';
const ELOAN_KEY = 'eloan_enabled';
const EINSURANCE_KEY = 'einsurance_enabled';

export const normaliseCommodity = (name: string) => String(name ?? '').trim().toLowerCase();

@Injectable()
export class SettingsService {
  constructor(private prisma: PrismaService) {}

  // ─── ORDER ACCEPTANCE (Milestone 3A feature flag) ────────────────────────
  // OFF (default): an accepted offer creates a CONFIRMED order, exactly as before.
  // ON: it creates a PENDING order that the seller must accept (or decline).
  async getOrderAcceptanceRequired(): Promise<boolean> {
    const row = await this.prisma.platformSetting.findUnique({ where: { key: ACCEPTANCE_KEY } });
    return parseAcceptanceFlag(row?.value);
  }

  async setOrderAcceptanceRequired(required: boolean, adminId: string) {
    if (typeof required !== 'boolean') throw new BadRequestException('required must be true or false');
    await this.prisma.platformSetting.upsert({
      where: { key: ACCEPTANCE_KEY },
      create: { key: ACCEPTANCE_KEY, value: String(required), updatedById: adminId },
      update: { value: String(required), updatedById: adminId },
    });
    await recordAudit(this.prisma, adminId, 'order_acceptance_flag_changed', 'setting', ACCEPTANCE_KEY, { required });
    return { orderAcceptanceRequired: required };
  }

  // ─── ELOAN (M1 switch, OFF by default) ───────────────────────────────────
  // OFF: products are not shown and no new application can be made. Running loans always continue.
  // ON: new applications go to eLoan and the older staff-confirmed loan form stops taking new ones.
  async getEloanEnabled(): Promise<boolean> {
    const row = await this.prisma.platformSetting.findUnique({ where: { key: ELOAN_KEY } });
    return row?.value === 'true';
  }

  async setEloanEnabled(enabled: boolean, adminId: string) {
    if (typeof enabled !== 'boolean') throw new BadRequestException('enabled must be true or false');
    await this.prisma.platformSetting.upsert({
      where: { key: ELOAN_KEY },
      create: { key: ELOAN_KEY, value: String(enabled), updatedById: adminId },
      update: { value: String(enabled), updatedById: adminId },
    });
    await recordAudit(this.prisma, adminId, 'eloan_flag_changed', 'setting', ELOAN_KEY, { enabled });
    return { eloanEnabled: enabled };
  }

  // ─── EINSURANCE (M3 switch, OFF by default) ──────────────────────────────
  // OFF: no quotation requests or applications. Policies and claims already running always continue.
  // ON: insurers on eInsurance take over and warehouses stop selling storage insurance in their own name.
  async getEinsuranceEnabled(): Promise<boolean> {
    const row = await this.prisma.platformSetting.findUnique({ where: { key: EINSURANCE_KEY } });
    return row?.value === 'true';
  }

  async setEinsuranceEnabled(enabled: boolean, adminId: string) {
    if (typeof enabled !== 'boolean') throw new BadRequestException('enabled must be true or false');
    await this.prisma.platformSetting.upsert({
      where: { key: EINSURANCE_KEY },
      create: { key: EINSURANCE_KEY, value: String(enabled), updatedById: adminId },
      update: { value: String(enabled), updatedById: adminId },
    });
    await recordAudit(this.prisma, adminId, 'einsurance_flag_changed', 'setting', EINSURANCE_KEY, { enabled });
    return { einsuranceEnabled: enabled };
  }

  // ─── PLATFORM FEE ────────────────────────────────────────────────────────
  async getPlatformFeePct(): Promise<number> {
    const row = await this.prisma.platformSetting.findUnique({ where: { key: FEE_KEY } });
    const n = row ? Number(row.value) : NaN;
    return Number.isFinite(n) && n >= 0 && n <= 100 ? n : DEFAULT_PLATFORM_FEE_PCT;
  }

  async setPlatformFeePct(pct: number, adminId: string) {
    if (!Number.isFinite(pct) || pct < 0 || pct > 25) {
      throw new BadRequestException('Platform fee must be between 0% and 25%');
    }
    await this.prisma.platformSetting.upsert({
      where: { key: FEE_KEY },
      create: { key: FEE_KEY, value: String(pct), updatedById: adminId },
      update: { value: String(pct), updatedById: adminId },
    });
    await recordAudit(this.prisma, adminId, 'platform_fee_changed', 'setting', FEE_KEY, { platformFeePct: pct });
    return { platformFeePct: pct };
  }

  // ─── COMMODITY PRICES ────────────────────────────────────────────────────
  listCommodityPrices() {
    return this.prisma.commodityPrice.findMany({ orderBy: { label: 'asc' } });
  }

  // Returns PKR per ton for a commodity, or null if the admin hasn't set one.
  async getCommodityPricePerTon(commodity: string): Promise<number | null> {
    const row = await this.prisma.commodityPrice.findUnique({ where: { commodity: normaliseCommodity(commodity) } });
    return row ? Number(row.pricePerTon) : null;
  }

  // Sets/updates a price. Receipts that were issued while no price existed
  // (marketValue 0 — "valuation pending") for this commodity are valued now.
  async setCommodityPrice(label: string, pricePerTon: number, adminId: string) {
    const key = normaliseCommodity(label);
    if (!key) throw new BadRequestException('Commodity name is required');
    if (!Number.isFinite(pricePerTon) || pricePerTon <= 0) {
      throw new BadRequestException('Price per ton must be greater than zero');
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const price = await tx.commodityPrice.upsert({
        where: { commodity: key },
        create: { commodity: key, label: label.trim(), pricePerTon, updatedById: adminId },
        update: { label: label.trim(), pricePerTon, updatedById: adminId },
      });

      const pending = await tx.warehouseReceipt.findMany({
        where: { marketValue: 0, commodity: { equals: key, mode: 'insensitive' } },
        select: { id: true, quantityTons: true },
      });
      for (const r of pending) {
        await tx.warehouseReceipt.update({
          where: { id: r.id },
          data: { marketValue: Math.round(r.quantityTons * pricePerTon * 100) / 100 },
        });
      }
      return { price, receiptsValued: pending.length };
    });
    await recordAudit(this.prisma, adminId, 'commodity_price_set', 'commodity', key, { pricePerTon, receiptsValued: result.receiptsValued });
    return result;
  }

  async deleteCommodityPrice(commodity: string) {
    await this.prisma.commodityPrice.deleteMany({ where: { commodity: normaliseCommodity(commodity) } });
    return { message: 'Price removed. New receipts for this commodity will be "valuation pending" until a price is set.' };
  }
}
