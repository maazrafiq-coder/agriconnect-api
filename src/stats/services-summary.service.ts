// One look at all four services for administrators: what is waiting for AgriConnect, and how much is running.
// Counts only. Decisions that belong to banks and insurers are not listed as administrator work.
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StockService } from '../stock/stock.service';

const DAY = 86_400_000;

@Injectable()
export class ServicesSummaryService {
  constructor(private prisma: PrismaService, private stock: StockService) {}

  async summary() {
    const db = this.prisma;
    const [institutions, loanDisputes, stockProblems, auctionsToReview, awardProblems, qualityCases, complaints, fees, loans, liveAuctions, scheduled, policies, openClaims, scans] = await Promise.all([
      db.institution.count({ where: { status: 'SUBMITTED' } }),
      db.loanDispute.count({ where: { status: 'OPEN' } }),
      this.stock.inconsistencies(),
      db.auction.count({ where: { status: 'SUBMITTED' } }),
      db.auctionAward.count({ where: { status: 'CONFIRMED', problemAt: { not: null }, order: { status: { notIn: ['COMPLETED', 'CANCELLED'] } } } }),
      db.qualityCase.count({ where: { status: 'UNDER_REVIEW' } }),
      db.insuranceComplaint.count({ where: { status: 'OPEN' } }),
      db.insurancePolicy.count({ where: { platformFeeStatus: 'REPORTED' } }),
      db.loan.groupBy({ by: ['status'], _count: true }),
      db.auction.count({ where: { status: 'LIVE' } }),
      db.auction.count({ where: { status: 'SCHEDULED' } }),
      db.insurancePolicy.count({ where: { status: 'ACTIVE' } }),
      db.insuranceClaim.count({ where: { status: { in: ['SUBMITTED', 'UNDER_REVIEW', 'INFO_REQUESTED', 'ASSESSMENT'] } } }),
      db.riceScan.count({ where: { status: 'COMPLETED', createdAt: { gte: new Date(Date.now() - 30 * DAY) } } }),
    ]);
    const loansIn = (s: string) => loans.find((l) => l.status === s)?._count ?? 0;
    return {
      waiting: { institutions, loanDisputes, stockProblems: stockProblems.length, auctionsToReview, awardProblems, qualityCases, complaints, fees },
      running: { activeLoans: loansIn('ACTIVE'), defaultedLoans: loansIn('DEFAULTED'), liveAuctions, scheduledAuctions: scheduled, activePolicies: policies, openClaims, riceScans30Days: scans },
    };
  }
}
