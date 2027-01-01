// Administrator settings for the e-Rice Analyzer. Off by default, and it cannot be turned on without an Anthropic key.
import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { recordAudit } from '../common/utils/audit.util';
import { RiceClaudeService } from './rice-claude.service';

const KEY = 'rice_analyzer_config';
export type RiceConfig = { enabled: boolean; dailyLimit: number; imageRetentionDays: number };
export const DEFAULT_RICE_CONFIG: RiceConfig = { enabled: false, dailyLimit: 10, imageRetentionDays: 90 };

@Injectable()
export class RiceConfigService {
  constructor(private prisma: PrismaService, private claude: RiceClaudeService) {}

  async get(): Promise<RiceConfig> {
    const row = await this.prisma.platformSetting.findUnique({ where: { key: KEY } });
    if (!row) return { ...DEFAULT_RICE_CONFIG };
    try { return { ...DEFAULT_RICE_CONFIG, ...JSON.parse(row.value) }; } catch { return { ...DEFAULT_RICE_CONFIG }; }
  }
  /** Public: whether a scan can be made now, and the rules that apply. */
  async info() {
    const c = await this.get();
    return { enabled: c.enabled && this.claude.configured(), dailyLimit: c.dailyLimit, imageRetentionDays: c.imageRetentionDays };
  }
  async requireOpen() {
    if (!(await this.info()).enabled) throw new BadRequestException('The Rice Analyzer is not open at the moment.');
    return this.get();
  }
  async forAdmin() { return { config: await this.get(), keySet: this.claude.configured(), model: this.claude.model() }; }

  async save(patch: Partial<RiceConfig>, adminId: string) {
    const before = await this.get();
    const next = { ...before, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as RiceConfig;
    if (next.enabled && !before.enabled && !this.claude.configured()) throw new BadRequestException('Add the Anthropic API key (ANTHROPIC_API_KEY) to the server settings before turning the analyzer on.');
    const value = JSON.stringify(next);
    await this.prisma.platformSetting.upsert({ where: { key: KEY }, create: { key: KEY, value, updatedById: adminId }, update: { value, updatedById: adminId } });
    await recordAudit(this.prisma, adminId, 'rice_analyzer_config_changed', 'setting', KEY, { before, after: next });
    return this.forAdmin();
  }
}
