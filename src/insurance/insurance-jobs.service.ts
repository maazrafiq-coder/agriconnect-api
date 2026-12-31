// Hourly: expired quotations, unpaid applications, ended policies and reminders. Each step can be repeated safely.
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InsurancePoliciesService } from './insurance-policies.service';
import { InsuranceQuotesService } from './insurance-quotes.service';

@Injectable()
export class InsuranceJobsService {
  private readonly logger = new Logger(InsuranceJobsService.name);
  private running = false;
  constructor(private quotes: InsuranceQuotesService, private policies: InsurancePoliciesService) {}

  @Cron(CronExpression.EVERY_HOUR)
  async hourly() {
    if (this.running) return;
    this.running = true;
    try {
      for (const [name, job] of [['quotations', () => this.quotes.expire()], ['policies', () => this.policies.expire()], ['reminders', () => this.policies.remind()]] as const) {
        await job().catch((e: any) => this.logger.error(`Insurance job "${name}" failed: ${e?.message}`));
      }
    } finally { this.running = false; }
  }
}
