// Platform-wide eInsurance settings, set by administrators. No premium, rate or cover rule lives here: those belong to insurers.
//
// The processing fee is AgriConnect's own charge for using the service. It is one fixed amount for everyone, whatever the
// insurer, premium or outcome, it is shown apart from the premium, and the applicant agrees to it before applying.
import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { recordAudit } from '../common/utils/audit.util';

const CONFIG = 'einsurance_config';

export interface InsuranceConfig {
  feeEnabled: boolean;
  feeAmount: number;
  feeInstructions: string; // how to pay AgriConnect's fee
  valueFlagPct: number; // declared value this far from the reference price is pointed out to the insurer
  notice: string;
}
export const DEFAULT_CONFIG: InsuranceConfig = {
  feeEnabled: false, feeAmount: 0, feeInstructions: '', valueFlagPct: 25,
  notice: [
    'AgriConnect introduces you to insurers. It is not an insurer and does not issue policies, collect premiums or decide claims.',
    'You are covered only when the insurer has confirmed your payment and issued its own policy.',
    'Read the exclusions and the deductible before you apply. Tell the insurer the truth about the goods: wrong details can end your cover.',
  ].join('\n'),
};

@Injectable()
export class InsuranceConfigService {
  constructor(private prisma: PrismaService, private settings: SettingsService) {}

  enabled() { return this.settings.getEinsuranceEnabled(); }
  async requireEnabled() { if (!(await this.enabled())) throw new BadRequestException('Insurance applications are not open at the moment.'); }

  async get(): Promise<InsuranceConfig> {
    const row = await this.prisma.platformSetting.findUnique({ where: { key: CONFIG } });
    if (!row) return { ...DEFAULT_CONFIG };
    try { return { ...DEFAULT_CONFIG, ...JSON.parse(row.value) }; } catch { return { ...DEFAULT_CONFIG }; }
  }

  /** What a new application is charged today. */
  async fee() {
    const c = await this.get();
    return c.feeEnabled && c.feeAmount > 0 ? { amount: c.feeAmount, instructions: c.feeInstructions } : { amount: 0, instructions: '' };
  }

  async info() {
    const [enabled, cfg, fee] = await Promise.all([this.enabled(), this.get(), this.fee()]);
    return { enabled, notice: cfg.notice, platformFee: fee.amount };
  }

  async save(patch: Partial<InsuranceConfig>, adminId: string) {
    const before = await this.get();
    const next = { ...before, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as InsuranceConfig;
    if (next.feeEnabled && (!(next.feeAmount > 0) || next.feeInstructions.trim().length < 10)) {
      throw new BadRequestException('To charge the processing fee, enter the amount and how people should pay it.');
    }
    const value = JSON.stringify(next);
    await this.prisma.platformSetting.upsert({ where: { key: CONFIG }, create: { key: CONFIG, value, updatedById: adminId }, update: { value, updatedById: adminId } });
    await recordAudit(this.prisma, adminId, 'einsurance_config_changed', 'setting', CONFIG, { before, after: next });
    return next;
  }
}
