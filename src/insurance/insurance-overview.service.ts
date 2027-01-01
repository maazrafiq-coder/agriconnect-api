// Dashboards: the applicant's, the insurer's and AgriConnect's read-only monitoring.
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { InsuranceClaimsService, OPEN_CLAIM } from './insurance-claims.service';
import { InsuranceCoreService } from './insurance-core.service';
import { InsurancePoliciesService, PENDING_STATUSES } from './insurance-policies.service';
import { InsuranceQuotesService } from './insurance-quotes.service';

const sum = <T>(rows: T[], f: (r: T) => number | null | undefined) => Math.round(rows.reduce((s, r) => s + (f(r) ?? 0), 0) * 100) / 100;

@Injectable()
export class InsuranceOverviewService {
  constructor(private prisma: PrismaService, private core: InsuranceCoreService, private quotes: InsuranceQuotesService, private policies: InsurancePoliciesService, private claims: InsuranceClaimsService) {}

  private totals(policies: any[], claims: any[]) {
    const issued = policies.filter((p) => p.issuedAt), active = policies.filter((p) => p.status === 'ACTIVE');
    return {
      policies: issued.length, active: active.length, expired: policies.filter((p) => p.status === 'EXPIRED').length, pending: policies.filter((p) => PENDING_STATUSES.includes(p.status)).length, insuredValue: sum(active, (p) => p.sumInsured), premiumPaid: sum(policies.filter((p) => p.paymentVerifiedAt), (p) => p.total),
      endingSoon: active.filter((p) => p.daysLeft <= 30).length, claims: claims.length, claimsOpen: claims.filter((c) => OPEN_CLAIM.includes(c.status)).length, claimsSettled: claims.filter((c) => c.status === 'SETTLED').length, claimsPaid: sum(claims, (c) => c.settlementAmount),
    };
  }

  async forUser(userId: string) {
    const [requests, policies, claims] = await Promise.all([this.quotes.listForUser(userId), this.policies.listFor({ userId }, 'APPLICANT'), this.claims.listFor({ userId }, 'APPLICANT')]);
    return { totals: this.totals(policies, claims), requests, policies, claims };
  }

  async forInsurer(userId: string) {
    const m = await this.core.insurer(userId);
    const where = { institutionId: m.institution.id };
    const [policies, claims, quotes, complaints, products] = await Promise.all([
      this.policies.listFor(where, 'INSURER'), this.claims.listFor(where, 'INSURER'), this.prisma.insuranceQuote.groupBy({ by: ['status'], where, _count: true }), this.prisma.insuranceComplaint.count({ where: { status: 'OPEN', insurerReply: null, policy: where } }), this.prisma.insuranceProduct.count({ where: { ...where, status: 'ACTIVE' } }),
    ]);
    const at = (...s: string[]) => policies.filter((p) => s.includes(p.status)).length;
    return {
      totals: this.totals(policies, claims), productsOnOffer: products,
      waiting: { quotations: quotes.find((q) => q.status === 'REQUESTED')?._count ?? 0, applications: policies.filter((p) => p.status === 'APPLIED' || (p.status === 'UNDERWRITING' && !p.infoRequest)).length, payments: at('PAYMENT_REPORTED'), toIssue: at('AWAITING_POLICY'), cancellations: policies.filter((p) => p.cancelRequestedAt && ['AWAITING_POLICY', 'ACTIVE'].includes(p.status)).length, claims: claims.filter((c) => OPEN_CLAIM.includes(c.status) && c.status !== 'INFO_REQUESTED').length, complaints },
    };
  }

  async forAdmin() {
    const [policies, claims, requests, insurers, complaints] = await Promise.all([
      this.policies.listFor({}, 'ADMIN'), this.claims.listFor({}, 'ADMIN'), this.prisma.insuranceQuoteRequest.count(), this.prisma.institution.groupBy({ by: ['status'], where: { type: 'INSURER' }, _count: true }), this.claims.complaints({}, 'ADMIN'),
    ]);
    const fee = (...s: string[]) => sum(policies.filter((p) => s.includes(p.platformFeeStatus!)), (p) => p.platformFee);
    const byInsurer = [...new Set(policies.map((p) => p.insurer.name))].map((name) => {
      const mine = policies.filter((p) => p.insurer.name === name), theirs = claims.filter((c) => c.insurer.name === name);
      return { name, ...this.totals(mine, theirs), refused: theirs.filter((c) => c.status === 'REJECTED').length, complaints: complaints.filter((c) => c.insurer === name && c.status === 'OPEN').length };
    });
    return { totals: { ...this.totals(policies, claims), requests, insurers: insurers.find((i) => i.status === 'APPROVED')?._count ?? 0, insurersWaiting: insurers.find((i) => i.status === 'SUBMITTED')?._count ?? 0, openComplaints: complaints.filter((c) => c.status === 'OPEN').length }, fees: { due: fee('DUE'), reported: fee('REPORTED'), paid: fee('PAID'), waived: fee('WAIVED') }, byInsurer, policies, claims, complaints };
  }
}
