// Platform-wide auction rules, set by administrators. An auction copies them when it is approved, so a later change
// never alters an auction that people are already bidding in.
import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { recordAudit } from '../common/utils/audit.util';

const ENABLED = 'eauction_enabled';
const CONFIG = 'eauction_config';

export interface AuctionConfig {
  minDurationMinutes: number;
  maxDurationDays: number;
  extensionWindowSec: number;   // suggested to the person creating an auction
  extensionSec: number;
  maxExtensions: number;
  certificateMaxDays: number;   // longest validity a laboratory may give a certificate
  inspectionDays: number;       // suggested time for the buyer to order an inspection after delivery
  decisionDays: number;         // procurement: how long sellers' offers stay binding after closing
  caseResponseDays: number;     // how long the seller has to answer a quality finding
  depositsEnabled: boolean;
  depositInstitutionId: string | null; // the partner bank that receives deposits; never AgriConnect
  depositInstructions: string;
  publishedRules: string;
}

export const DEFAULT_CONFIG: AuctionConfig = {
  minDurationMinutes: 30, maxDurationDays: 14, extensionWindowSec: 300, extensionSec: 300, maxExtensions: 10, certificateMaxDays: 60, inspectionDays: 3, decisionDays: 3,
  caseResponseDays: 3, depositsEnabled: false, depositInstitutionId: null, depositInstructions: '',
  publishedRules: [
    'A bid is a binding commitment to trade at that price and quantity. It cannot be withdrawn or lowered.',
    'You may not bid in your own auction, through another account or together with a person connected to the seller or buyer.',
    'When two bids are equal, the earlier one is ahead. The AgriConnect server clock decides the time of every bid.',
    'AgriConnect may cancel an auction, remove an obviously mistaken bid before closing, or bar a participant, and records the reason.',
    'The laboratory certificate describes the agreed quality. After delivery the buyer may order an independent inspection within the stated days.',
    'An award is cancelled for quality only after an approved laboratory finds a difference beyond the stated limits and AgriConnect has reviewed the case.',
    'Payment is made directly between the buyer and the seller. AgriConnect does not collect or hold money.',
  ].join('\n'),
};

@Injectable()
export class AuctionConfigService {
  /** Set by the auction clock, so it starts again as soon as auctions are found to be open. */
  onOpen?: () => void;
  constructor(private prisma: PrismaService) {}

  async enabled(): Promise<boolean> {
    const on = (await this.prisma.platformSetting.findUnique({ where: { key: ENABLED } }))?.value === 'true';
    if (on) this.onOpen?.();
    return on;
  }

  async requireEnabled() {
    if (!(await this.enabled())) throw new BadRequestException('Auctions are not open yet.');
  }

  async setEnabled(enabled: boolean, adminId: string) {
    if (typeof enabled !== 'boolean') throw new BadRequestException('Choose on or off.');
    await this.prisma.platformSetting.upsert({ where: { key: ENABLED }, create: { key: ENABLED, value: String(enabled), updatedById: adminId }, update: { value: String(enabled), updatedById: adminId } });
    await recordAudit(this.prisma, adminId, 'eauction_flag_changed', 'setting', ENABLED, { enabled });
    if (enabled) this.onOpen?.();
    return { enabled };
  }

  async get(): Promise<AuctionConfig> {
    const row = await this.prisma.platformSetting.findUnique({ where: { key: CONFIG } });
    if (!row) return { ...DEFAULT_CONFIG };
    try { return { ...DEFAULT_CONFIG, ...JSON.parse(row.value) }; } catch { return { ...DEFAULT_CONFIG }; }
  }

  /** The bank that receives deposits, or null while deposits are off or that bank may not take on business. */
  async depositBank(cfg?: AuctionConfig) {
    const c = cfg ?? (await this.get());
    if (!c.depositsEnabled || !c.depositInstitutionId) return null;
    const bank = await this.prisma.institution.findUnique({ where: { id: c.depositInstitutionId }, select: { id: true, name: true, type: true, status: true, licenceExpiresAt: true } });
    return bank && bank.type === 'BANK' && bank.status === 'APPROVED' && bank.licenceExpiresAt > new Date() ? { id: bank.id, name: bank.name } : null;
  }

  async save(patch: Partial<AuctionConfig>, adminId: string) {
    const next = { ...(await this.get()), ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as AuctionConfig;
    if (next.depositsEnabled && (!(await this.depositBank(next)) || next.depositInstructions.trim().length < 10)) {
      throw new BadRequestException('Deposits need an approved partner bank and its payment instructions first.');
    }
    const value = JSON.stringify(next);
    await this.prisma.platformSetting.upsert({ where: { key: CONFIG }, create: { key: CONFIG, value, updatedById: adminId }, update: { value, updatedById: adminId } });
    await recordAudit(this.prisma, adminId, 'eauction_config_changed', 'setting', CONFIG, patch);
    return next;
  }
}
