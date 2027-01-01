// Quotation requests. One request can go to up to five insurers; each answers on its own and never sees the others.
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { formatDocumentNumber } from '../common/utils/document-number.util';
import { StoredFile } from '../common/utils/files.util';
import { InsuranceConfigService } from './insurance-config.service';
import { DECIDERS, InsuranceCoreService, personSelect } from './insurance-core.service';
import { InsuranceProductsService, productView } from './insurance-products.service';
import { InsuranceSubjectsService } from './insurance-subjects.service';
import { InsuranceDocumentDto, QuoteDto, QuoteRequestDto, SelectQuoteDto } from './insurance.dto';
import { coverDays, dateOnly, day, daysBetween, dec, deviationPct, json, mismatch, num, pkr, RISKS, todayPk, totalOf, words } from './insurance.util';

const WAITING = ['REQUESTED', 'INFO_REQUESTED'];
const quoteInclude = { institution: { select: { id: true, name: true, city: true } }, policy: { select: { id: true, applicationNumber: true, status: true } }, events: { orderBy: { createdAt: 'asc' as const } } };

@Injectable()
export class InsuranceQuotesService {
  constructor(private prisma: PrismaService, private core: InsuranceCoreService, private config: InsuranceConfigService, private products: InsuranceProductsService, private subjects: InsuranceSubjectsService) {}

  // ─── VIEWS ────────────────────────────────────────────────────────────────
  requestView(r: any, flagPct?: number) {
    const deviation = deviationPct(r.declaredValue, r.referenceValue);
    return {
      id: r.id, requestNumber: r.requestNumber, category: r.category, commodity: r.commodity, quantityTons: num(r.quantityTons), declaredValue: num(r.declaredValue), referenceValue: num(r.referenceValue), valueDeviationPct: deviation,
      ...(flagPct != null && { valueFlagged: deviation != null && Math.abs(deviation) >= flagPct }), coverFrom: r.coverFrom, coverTo: r.coverTo, risks: r.risks, subject: r.subject, details: r.details, notes: r.notes, createdAt: r.createdAt, documents: this.core.documents(r.documents),
    };
  }
  private quoteView(q: any) {
    const { paymentInstructions, createdById, ...product } = q.productSnapshot as any;
    return {
      id: q.id, status: q.status, statusNote: q.statusNote, institution: q.institution, product, sumInsured: num(q.sumInsured), premium: num(q.premium), tax: num(q.tax), insurerFee: num(q.insurerFee), total: num(q.total), deductible: q.deductible,
      coverFrom: q.coverFrom, coverTo: q.coverTo, coverage: q.coverage, exclusions: q.exclusions, conditions: q.conditions, validUntil: q.validUntil, quotedAt: q.quotedAt, createdAt: q.createdAt, policy: q.policy, events: this.core.events(q.events ?? []),
    };
  }

  // ─── APPLICANT ────────────────────────────────────────────────────────────
  async create(userId: string, dto: QuoteRequestDto, key?: string) {
    const prior = key && (await this.prisma.insuranceQuoteRequest.findUnique({ where: { userId_clientRequestId: { userId, clientRequestId: key } } }));
    if (prior) return this.getForUser(userId, prior.id);
    await this.config.requireEnabled();
    const from = dateOnly(dto.coverFrom), to = dateOnly(dto.coverTo), today = todayPk();
    if (from < today) throw new BadRequestException('Cover cannot start in the past.');
    if (daysBetween(today, from) > 180) throw new BadRequestException('Cover must start within 180 days.');
    if (to < from) throw new BadRequestException('Cover must end on or after the day it starts.');
    const risks = [...new Set(dto.risks ?? [])];
    if (risks.some((r) => !RISKS[dto.category].includes(r))) throw new BadRequestException('One of these risks does not belong to this type of insurance.');
    const subject = await this.subjects.load(userId, dto);
    const ids = [...new Set(dto.productIds)];
    const products = await this.prisma.insuranceProduct.findMany({ where: { id: { in: ids }, ...this.products.liveWhere() }, include: { institution: { select: { name: true } } } });
    if (products.length !== ids.length) throw new BadRequestException('One of these products is no longer offered. Refresh the list.');
    for (const p of products) {
      const why = mismatch(p, { category: dto.category, commodity: subject.commodity, value: dto.declaredValue, days: coverDays(from, to), season: dto.details?.season, places: subject.places });
      if (why) throw new BadRequestException(`${p.name} (${p.institution.name}) ${why}.`);
    }
    await this.subjects.assertNotCovered(this.prisma, { key: subject.key, commodity: subject.commodity, quantityTons: dto.quantityTons, from, to, allows: products.every((p) => p.allowsOtherCover) });
    let id: string;
    try {
      id = await this.prisma.$transaction(async (tx) => {
        const r = await tx.insuranceQuoteRequest.create({
          data: {
            userId, category: dto.category, ...subject.key, commodity: subject.commodity, quantityTons: dto.quantityTons, declaredValue: dto.declaredValue, referenceValue: subject.referenceValue, coverFrom: from, coverTo: to, risks,
            subject: json(subject.snapshot), details: dto.details ? json(dto.details) : undefined, notes: dto.notes?.trim() || null, consentAt: new Date(), clientRequestId: key || null,
          },
        });
        await tx.insuranceQuoteRequest.update({ where: { id: r.id }, data: { requestNumber: formatDocumentNumber('IQR', r.requestSeq, r.createdAt) } });
        for (const { institution, ...p } of products) {
          const q = await tx.insuranceQuote.create({ data: { requestId: r.id, productId: p.id, institutionId: p.institutionId, productVersion: p.version, productSnapshot: json(productView(p)) } });
          await this.core.event(tx, { quoteId: q.id }, 'REQUESTED', 'APPLICANT', userId);
        }
        return r.id;
      });
    } catch (e: any) {
      const same = e?.code === 'P2002' && key && (await this.prisma.insuranceQuoteRequest.findUnique({ where: { userId_clientRequestId: { userId, clientRequestId: key } } }));
      if (same) return this.getForUser(userId, same.id);
      throw e;
    }
    const quotes = await this.prisma.insuranceQuote.findMany({ where: { requestId: id }, include: { request: true } });
    for (const q of quotes) await this.core.send(await this.core.toInsurer(q.institutionId, 'quotations', 'New quotation request', `${q.request.requestNumber}: ${words(q.request.category)} insurance for ${num(q.request.quantityTons)} tons of ${q.request.commodity}, declared value ${pkr(+q.request.declaredValue)}.`, 'insurancequote', q.id));
    return this.getForUser(userId, id);
  }

  async listForUser(userId: string) {
    const rows = await this.prisma.insuranceQuoteRequest.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 200, include: { documents: true, quotes: { include: quoteInclude, orderBy: { createdAt: 'asc' } } } });
    return rows.map((r) => ({ ...this.requestView(r), quotes: r.quotes.map((q) => this.quoteView(q)) }));
  }
  async getForUser(userId: string, id: string) {
    const r = await this.prisma.insuranceQuoteRequest.findUnique({ where: { id }, include: { documents: true, quotes: { include: quoteInclude, orderBy: { createdAt: 'asc' } } } });
    if (!r || r.userId !== userId) throw new NotFoundException('Quotation request not found');
    return { ...this.requestView(r), quotes: r.quotes.map((q) => this.quoteView(q)), platformFee: (await this.config.fee()).amount };
  }

  async addDocument(userId: string, id: string, dto: InsuranceDocumentDto, file?: StoredFile) {
    const r = await this.prisma.insuranceQuoteRequest.findUnique({ where: { id }, include: { quotes: true, _count: { select: { documents: true } } } });
    if (!r || r.userId !== userId) throw new NotFoundException('Quotation request not found');
    if (!r.quotes.some((q) => [...WAITING, 'QUOTED'].includes(q.status))) throw new BadRequestException('This request is closed.');
    if (r._count.documents >= 20) throw new BadRequestException('You can add up to 20 documents.');
    await this.core.addDocument(this.prisma as any, { requestId: id }, 'SUPPORTING', dto.label, 'APPLICANT', userId, file);
    return this.getForUser(userId, id);
  }

  private async ownQuote(userId: string, quoteId: string) {
    const q = await this.prisma.insuranceQuote.findUnique({ where: { id: quoteId }, include: { request: true, institution: true, policy: true } });
    if (!q || q.request.userId !== userId) throw new NotFoundException('Quotation not found');
    return q;
  }

  async respond(userId: string, quoteId: string, note: string) {
    const q = await this.ownQuote(userId, quoteId);
    await this.prisma.$transaction(async (tx) => {
      await this.core.move('insuranceQuote', tx, quoteId, ['INFO_REQUESTED'], { status: 'REQUESTED', statusNote: null });
      await this.core.event(tx, { quoteId }, 'INFO_PROVIDED', 'APPLICANT', userId, note);
    });
    await this.core.send(await this.core.toInsurer(q.institutionId, 'quotations', 'The applicant answered your question', `${q.request.requestNumber}: ${note.trim().slice(0, 200)}`, 'insurancequote', quoteId));
    return this.getForUser(userId, q.requestId);
  }

  /** The applicant no longer wants any of the quotations. */
  async withdraw(userId: string, requestId: string) {
    const r = await this.getForUser(userId, requestId);
    if (r.quotes.some((q) => q.status === 'SELECTED')) throw new BadRequestException('You already applied with one of these quotations. Cancel the application instead.');
    const closed = await this.prisma.$transaction(async (tx) => {
      const open = await tx.insuranceQuote.findMany({ where: { requestId, status: { in: ['REQUESTED', 'INFO_REQUESTED', 'QUOTED'] } } });
      for (const q of open) {
        await this.core.move('insuranceQuote', tx, q.id, [q.status], { status: 'CLOSED', closedAt: new Date(), statusNote: 'Withdrawn by the applicant' });
        await this.core.event(tx, { quoteId: q.id }, 'WITHDRAWN', 'APPLICANT', userId);
      }
      return open;
    });
    if (!closed.length) throw new BadRequestException('This request is already closed.');
    for (const q of closed) await this.core.send(await this.core.toInsurer(q.institutionId, 'quotations', 'Quotation request withdrawn', r.requestNumber!, 'insurancequote', q.id));
    return this.getForUser(userId, requestId);
  }

  /** Turns the chosen quotation into an application for a policy. The figures and wording are copied and never change. */
  async select(userId: string, quoteId: string, dto: SelectQuoteDto) {
    const q = await this.ownQuote(userId, quoteId);
    if (q.policy) return { policyId: q.policy.id, applicationNumber: q.policy.applicationNumber };
    await this.config.requireEnabled();
    const fee = await this.config.fee();
    if (!dec(fee.amount).eq(dto.platformFee)) throw new ConflictException('The AgriConnect processing fee has changed. Check the new amount and try again.');
    if (q.institution.status !== 'APPROVED' || q.institution.licenceExpiresAt <= new Date()) throw new BadRequestException('This insurer cannot take new applications at the moment.');
    const key = { receiptId: q.request.receiptId, transportRequestId: q.request.transportRequestId, plotId: q.request.plotId };
    if (dto.loanApplicationId) await this.checkLoan(userId, dto.loanApplicationId, key.receiptId);
    const { policy, closed } = await this.prisma.$transaction(async (tx) => {
      await this.subjects.lock(tx, key);
      await tx.$queryRaw`SELECT "id" FROM "insurance_quotes" WHERE "requestId" = ${q.requestId} ORDER BY "id" FOR UPDATE`;
      const now = await tx.insuranceQuote.findUniqueOrThrow({ where: { id: quoteId } });
      if (now.status !== 'QUOTED') throw new ConflictException(`This quotation is ${words(now.status)}. Refresh and try again.`);
      if (+now.quotedAt! !== +new Date(dto.quotedAt)) throw new ConflictException('The insurer changed this quotation while you were reading it. Check it again.');
      if (now.validUntil! < todayPk()) throw new BadRequestException('This quotation has expired. Ask the insurer for a new one.');
      const snapshot = now.productSnapshot as any;
      await this.subjects.assertNotDispatched(tx, key);
      await this.subjects.assertNotCovered(tx, { key, commodity: q.request.commodity, quantityTons: q.request.quantityTons, from: now.coverFrom!, to: now.coverTo!, allows: !!snapshot.allowsOtherCover });
      if (key.receiptId) {
        const { balance } = await this.subjects.stockOf(tx, key.receiptId);
        if (dec(q.request.quantityTons).gt(balance)) throw new BadRequestException(`Only ${balance} tons are still stored on this receipt. Ask for a new quotation.`);
      }
      const terms = {
        productName: snapshot.name, productVersion: now.productVersion, structure: snapshot.structure, risks: snapshot.risks, otherRisks: snapshot.otherRisks, coverage: now.coverage, exclusions: now.exclusions, deductible: now.deductible, conditions: now.conditions,
        claimsProcess: snapshot.claimsProcess, claimNoticeDays: snapshot.claimNoticeDays, areaTrigger: snapshot.areaTrigger, allowsOtherCover: snapshot.allowsOtherCover, requiredDocuments: snapshot.requiredDocuments, paymentInstructions: snapshot.paymentInstructions,
        coverFrom: day(now.coverFrom!), coverTo: day(now.coverTo!), platformFeeInstructions: fee.instructions || null,
      };
      const p = await tx.insurancePolicy.create({
        data: {
          quoteId, userId, institutionId: q.institutionId, productId: q.productId, category: q.request.category, ...key, loanApplicationId: dto.loanApplicationId ?? null, terms: json(terms), commodity: q.request.commodity, quantityTons: q.request.quantityTons,
          sumInsured: now.sumInsured!, premium: now.premium!, tax: now.tax!, insurerFee: now.insurerFee!, total: now.total!, acceptedTermsAt: new Date(), coverFrom: now.coverFrom!, coverTo: now.coverTo!,
          platformFee: fee.amount, platformFeeStatus: fee.amount > 0 ? 'PENDING' : 'NONE',
        },
      });
      const applicationNumber = formatDocumentNumber('IPA', p.applicationSeq, p.createdAt);
      await tx.insurancePolicy.update({ where: { id: p.id }, data: { applicationNumber } });
      await tx.insuranceQuote.update({ where: { id: quoteId }, data: { status: 'SELECTED', closedAt: new Date() } });
      await this.core.event(tx, { quoteId, policyId: p.id }, 'APPLIED', 'APPLICANT', userId, null, { total: +now.total!, platformFee: fee.amount });
      const others = await tx.insuranceQuote.findMany({ where: { requestId: q.requestId, id: { not: quoteId }, status: { in: ['REQUESTED', 'INFO_REQUESTED', 'QUOTED'] } } });
      for (const o of others) {
        await tx.insuranceQuote.update({ where: { id: o.id }, data: { status: 'CLOSED', closedAt: new Date(), statusNote: 'The applicant chose another insurer' } });
        await this.core.event(tx, { quoteId: o.id }, 'NOT_CHOSEN', 'SYSTEM', null);
      }
      return { policy: { id: p.id, applicationNumber }, closed: others };
    });
    await this.core.send(await this.core.toInsurer(q.institutionId, 'policies', 'New insurance application', `${policy.applicationNumber}: the applicant accepted your quotation of ${pkr(+q.total!)}.`, 'insurancepolicy', policy.id));
    for (const o of closed) await this.core.send(await this.core.toInsurer(o.institutionId, 'quotations', 'The applicant chose another insurer', q.request.requestNumber!, 'insurancequote', o.id));
    return { policyId: policy.id, applicationNumber: policy.applicationNumber };
  }

  /** A policy may be linked only to the applicant's own loan on the same warehouse receipt. */
  async checkLoan(userId: string, applicationId: string, receiptId: string | null) {
    const a = await this.prisma.loanApplication.findUnique({ where: { id: applicationId }, include: { institution: { select: { id: true, name: true } } } });
    if (!a || a.borrowerId !== userId) throw new NotFoundException('Loan not found');
    if (!receiptId || a.receiptId !== receiptId) throw new BadRequestException('This loan is secured by different goods.');
    if (['REJECTED', 'WITHDRAWN', 'CANCELLED', 'EXPIRED'].includes(a.status)) throw new BadRequestException('This loan application is closed.');
    return a;
  }

  // ─── INSURER ──────────────────────────────────────────────────────────────
  private insurerView(q: any, flagPct: number) { return { ...this.quoteView(q), request: this.requestView(q.request, flagPct), applicant: this.core.person(q.request.user) }; }
  private readonly insurerInclude = { ...quoteInclude, request: { include: { documents: true, user: personSelect } } };

  async listForInsurer(userId: string) {
    const m = await this.core.insurer(userId);
    const [rows, cfg] = await Promise.all([this.prisma.insuranceQuote.findMany({ where: { institutionId: m.institution.id }, orderBy: { createdAt: 'desc' }, take: 300, include: this.insurerInclude }), this.config.get()]);
    return rows.map((q) => this.insurerView(q, cfg.valueFlagPct));
  }
  async getForInsurer(userId: string, id: string) {
    const m = await this.core.insurer(userId);
    const q = await this.prisma.insuranceQuote.findUnique({ where: { id }, include: this.insurerInclude });
    if (!q || q.institutionId !== m.institution.id) throw new NotFoundException('Quotation not found');
    const r = q.request;
    const otherCover = await this.subjects.covers(this.prisma, r, { from: r.coverFrom, to: r.coverTo }, q.policy?.id, r.plotId ? r.commodity : undefined);
    // Another insurer's cover is mentioned, but not whose it is or on what terms.
    return { ...this.insurerView(q, (await this.config.get()).valueFlagPct), otherCover: otherCover.map(({ quantityTons, coverFrom, coverTo, status }) => ({ quantityTons, coverFrom, coverTo, status })) };
  }
  private async forInsurer(userId: string, id: string, decide = false) {
    const m = await this.core.insurer(userId, { business: true, ...(decide && { roles: DECIDERS }) });
    const q = await this.prisma.insuranceQuote.findUnique({ where: { id }, include: { request: true } });
    if (!q || q.institutionId !== m.institution.id) throw new NotFoundException('Quotation not found');
    return { m, q };
  }

  async requestInfo(userId: string, id: string, note: string) {
    const { m, q } = await this.forInsurer(userId, id);
    await this.prisma.$transaction(async (tx) => {
      await this.core.move('insuranceQuote', tx, id, ['REQUESTED'], { status: 'INFO_REQUESTED', statusNote: note.trim() });
      await this.core.event(tx, { quoteId: id }, 'INFO_REQUESTED', 'INSURER', userId, note);
    });
    await this.core.send(this.core.toUser(q.request.userId, 'The insurer needs more information', `${m.institution.name}, ${q.request.requestNumber}: ${note.trim().slice(0, 300)}`, 'insurancequote', q.requestId));
    return this.getForInsurer(userId, id);
  }

  /** Sends a quotation, or replaces one the applicant has not accepted yet. */
  async quote(userId: string, id: string, dto: QuoteDto) {
    const { m, q } = await this.forInsurer(userId, id, true);
    const from = dateOnly(dto.coverFrom), to = dateOnly(dto.coverTo), validUntil = dateOnly(dto.validUntil), today = todayPk();
    if (from < q.request.coverFrom || to > q.request.coverTo || to < from) throw new BadRequestException(`Cover must fall within the requested dates (${day(q.request.coverFrom)} to ${day(q.request.coverTo)}).`);
    if (from < today) throw new BadRequestException('Cover cannot start in the past. Ask the applicant to send a new request.');
    if (validUntil < today) throw new BadRequestException('The quotation must stay open until at least today.');
    if (validUntil > from) throw new BadRequestException('The quotation cannot stay open after the cover starts.');
    if (dec(dto.sumInsured).gt(q.request.declaredValue)) throw new BadRequestException(`The insured value cannot be more than the declared value (${pkr(+q.request.declaredValue)}).`);
    const total = totalOf(dto);
    await this.prisma.$transaction(async (tx) => {
      await this.core.move('insuranceQuote', tx, id, ['REQUESTED', 'QUOTED'], {
        status: 'QUOTED', statusNote: null, sumInsured: dto.sumInsured, premium: dto.premium, tax: dto.tax, insurerFee: dto.insurerFee, total, deductible: dto.deductible.trim(), coverFrom: from, coverTo: to, coverage: dto.coverage.trim(),
        exclusions: dto.exclusions.trim(), conditions: dto.conditions?.trim() || null, validUntil, quotedAt: new Date(), quotedById: userId,
      });
      await this.core.event(tx, { quoteId: id }, 'QUOTED', 'INSURER', userId, null, { sumInsured: dto.sumInsured, premium: dto.premium, tax: dto.tax, insurerFee: dto.insurerFee, total: +total, validUntil: day(validUntil) });
    });
    await this.core.send(this.core.toUser(q.request.userId, 'Insurance quotation received', `${m.institution.name} quoted ${pkr(+total)} for ${q.request.requestNumber}. Open until ${day(validUntil)}.`, 'insurancequote', q.requestId));
    return this.getForInsurer(userId, id);
  }

  async decline(userId: string, id: string, note: string) {
    const { m, q } = await this.forInsurer(userId, id);
    await this.prisma.$transaction(async (tx) => {
      await this.core.move('insuranceQuote', tx, id, ['REQUESTED', 'INFO_REQUESTED', 'QUOTED'], { status: 'DECLINED', statusNote: note.trim(), closedAt: new Date() });
      await this.core.event(tx, { quoteId: id }, 'DECLINED', 'INSURER', userId, note);
    });
    await this.core.send(this.core.toUser(q.request.userId, 'An insurer declined your request', `${m.institution.name}, ${q.request.requestNumber}: ${note.trim().slice(0, 300)}`, 'insurancequote', q.requestId));
    return this.getForInsurer(userId, id);
  }

  // ─── CLOCK ────────────────────────────────────────────────────────────────
  /** Quotations past their date, and requests nobody answered before the cover was due to start. */
  async expire() {
    const today = todayPk();
    const rows = await this.prisma.insuranceQuote.findMany({ where: { OR: [{ status: 'QUOTED', validUntil: { lt: today } }, { status: { in: ['REQUESTED', 'INFO_REQUESTED'] }, request: { coverFrom: { lt: today } } }] }, include: { request: true, institution: { select: { name: true } } }, take: 500 });
    let done = 0;
    for (const q of rows) {
      const moved = await this.prisma.$transaction(async (tx) => {
        const r = await tx.insuranceQuote.updateMany({ where: { id: q.id, status: q.status, ...(q.status === 'QUOTED' && { validUntil: { lt: today } }) }, data: { status: 'EXPIRED', closedAt: new Date() } });
        if (r.count) await this.core.event(tx, { quoteId: q.id }, 'EXPIRED', 'SYSTEM', null);
        return r.count;
      });
      if (!moved) continue;
      done++;
      await this.core.send(this.core.toUser(q.request.userId, q.status === 'QUOTED' ? 'Insurance quotation expired' : 'Insurance request expired', `${q.institution.name}, ${q.request.requestNumber}. You can send a new request.`, 'insurancequote', q.requestId));
    }
    return done;
  }
}
