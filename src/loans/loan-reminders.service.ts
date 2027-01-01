// Hourly: expired approvals, and reminders about repayments, storage and licences.
// Each reminder claims a key first, so a restart or a second server never sends it twice.
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { NotificationType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService, NotifyInput } from '../notifications/notifications.service';
import { destination } from '../notifications/destinations';
import { InstitutionsService } from '../institutions/institutions.service';
import { LoanApplicationsService } from './loan-applications.service';
import { balances, dateOnly, daysBetween, dec, pkr, scheduleState, todayPk } from './loan-math.util';

const DAY = 86_400_000;
const day = (d: Date) => d.toISOString().slice(0, 10);

@Injectable()
export class LoanRemindersService {
  private readonly logger = new Logger(LoanRemindersService.name);
  private running = false;
  constructor(private prisma: PrismaService, private notifications: NotificationsService, private institutions: InstitutionsService, private applications: LoanApplicationsService) {}

  @Cron(CronExpression.EVERY_HOUR)
  async hourly() {
    if (this.running) return;
    this.running = true;
    try {
      for (const [name, job] of [['approvals', () => this.applications.expireApprovals()], ['repayments', () => this.repayments()], ['storage', () => this.storage()], ['insurance', () => this.insurance()], ['licences', () => this.licences()]] as const) {
        await job().catch((e: any) => this.logger.error(`Loan job "${name}" failed: ${e?.message}`));
      }
    } finally { this.running = false; }
  }

  private async once(key: string, make: () => Promise<NotifyInput[]>) {
    const claimed = await this.prisma.reminderLog.createMany({ data: [{ key }], skipDuplicates: true });
    if (claimed.count) await this.notifications.notifyMany(await make());
    return claimed.count;
  }

  async repayments() {
    const today = todayPk();
    let sent = 0;
    // Small pages, so memory stays flat however many loans there are.
    for (let cursor: string | undefined; ; ) {
      const loans = await this.prisma.loan.findMany({
        where: { status: { in: ['ACTIVE', 'DEFAULTED'] } }, orderBy: { id: 'asc' }, take: 100, ...(cursor && { cursor: { id: cursor }, skip: 1 }), include: { schedule: true, entries: { select: { component: true, amount: true } }, application: true },
      });
      for (const l of loans) {
        const rows = l.schedule.map((r) => ({ ...r, principal: dec(r.principal), markup: dec(r.markup), charges: dec(r.charges) }));
        for (const r of scheduleState(rows, balances(l.entries))) {
          if (r.remaining.lte(0)) continue;
          const left = daysBetween(today, r.dueDate);
          const amount = pkr(+r.remaining);
          const due = (title: string, body: string) => ({ ...this.applications.toBorrower(l.application, title, body), type: NotificationType.PAYMENT_DUE });
          if (left < 0) {
            const late = -left;
            sent += await this.once(`overdue:${l.id}:${r.number}:${Math.floor((late - 1) / 7)}`, async () => [
              due('Loan payment overdue', `${amount} on ${l.loanNumber} was due on ${day(r.dueDate)}. Contact your bank if you cannot pay.`), ...(await this.applications.toBank(l.application, 'Loan payment overdue', `${l.loanNumber}: ${amount}, ${late} day${late > 1 ? 's' : ''} late.`, 'loans')),
            ]);
          } else if (left <= 7) {
            const step = left === 0 ? 'today' : left <= 1 ? '1' : left <= 3 ? '3' : '7';
            sent += await this.once(`due:${l.id}:${r.number}:${step}`, async () => [due(left === 0 ? 'Loan payment due today' : 'Loan payment coming up', `${amount} on ${l.loanNumber} is due ${left === 0 ? 'today' : `on ${day(r.dueDate)}`}.`)]);
          }
        }
      }
      if (loans.length < 100) return sent;
      cursor = loans[loans.length - 1].id;
    }
  }

  /** Pledged goods whose storage period is about to end. */
  async storage() {
    const rows = await this.prisma.loanPledge.findMany({ where: { status: { not: 'RELEASED' }, receipt: { expiryDate: { lte: new Date(Date.now() + 14 * DAY) } } }, include: { application: true, receipt: true }, take: 500 });
    let sent = 0;
    for (const p of rows) {
      const body = `Storage for receipt ${p.receipt.receiptNumber} ends on ${day(p.receipt.expiryDate)} while the goods are pledged.`;
      sent += await this.once(`storage:${p.id}:${day(p.receipt.expiryDate)}`, async () => [this.applications.toBorrower(p.application, 'Storage period ending', body), ...(await this.applications.toBank(p.application, 'Storage period ending', body, p.application.status === 'ACCEPTED' ? 'loans' : 'applications')), await this.applications.toWarehouse(p.application, 'Storage period ending', 'The goods are pledged to a bank')]);
    }
    return sent;
  }

  /** Required insurance that is ending, has ended or was cancelled. The loan itself is not changed. */
  async insurance() {
    const today = todayPk();
    const rows = await this.prisma.loan.findMany({
      where: { status: { in: ['ACTIVE', 'DEFAULTED'] }, OR: [{ insuranceValidUntil: { lte: new Date(+today + 14 * DAY) } }, { insurancePolicy: { status: { not: 'ACTIVE' } } }] }, include: { application: true, insurancePolicy: { select: { status: true } } }, take: 1000,
    });
    let sent = 0;
    for (const l of rows) {
      if (!(l.application.approvedTerms as any)?.insuranceRequired || !l.insuranceValidUntil) continue;
      const cancelled = l.insurancePolicy?.status === 'CANCELLED';
      const ended = l.insuranceValidUntil < today;
      const title = cancelled ? 'Loan insurance was cancelled' : ended ? 'Loan insurance has ended' : 'Loan insurance is ending';
      const body = `${l.loanNumber}: policy ${l.insuranceReference} ${cancelled ? 'was cancelled' : `${ended ? 'ended' : 'ends'} on ${day(l.insuranceValidUntil)}`}. This loan requires insurance.`;
      sent += await this.once(`loan-insurance:${l.id}:${l.insuranceReference}:${day(l.insuranceValidUntil)}:${cancelled ? 'cancelled' : ended ? 'ended' : 'soon'}`, async () => [this.applications.toBorrower(l.application, title, body), ...(await this.applications.toBank(l.application, title, body, 'loans'))]);
    }
    return sent;
  }

  async licences() {
    const rows = await this.prisma.institution.findMany({ where: { status: 'APPROVED', licenceExpiresAt: { lte: new Date(Date.now() + 30 * DAY) } } });
    let sent = 0;
    for (const i of rows) {
      const expired = i.licenceExpiresAt <= new Date();
      sent += await this.once(`licence:${i.id}:${day(dateOnly(i.licenceExpiresAt))}:${expired ? 'expired' : 'soon'}`, async () => {
        const [managers, admins] = await Promise.all([this.institutions.staffIds(i.id, ['MANAGER']), this.prisma.user.findMany({ where: { role: 'ADMIN', isActive: true }, select: { id: true } })]);
        const base = { type: NotificationType.SYSTEM, title: `${i.type === 'BANK' ? 'Bank' : 'Insurer'} licence ${expired ? 'expired' : 'expiring'}`, body: `${i.name}: ${day(i.licenceExpiresAt)}. New ${i.type === 'BANK' ? 'loans' : 'policies'} stop once it expires.` };
        return [...managers.map((userId) => ({ ...base, userId, data: destination(i.type === 'BANK' ? '/bank-portal' : '/insurer-portal', { tab: 'institution' }) })), ...admins.map((a) => ({ ...base, userId: a.id, data: destination('/admin', { tab: 'institutions', entityType: 'institution', entityId: i.id }) }))];
      });
    }
    return sent;
  }
}
