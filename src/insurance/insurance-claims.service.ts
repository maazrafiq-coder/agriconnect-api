// Claims and complaints. Only the insurer assesses, decides and pays. AgriConnect shows its own records and follows up
// complaints, but has no way to approve a claim or change a decision.
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InsuranceClaimStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { formatDocumentNumber } from '../common/utils/document-number.util';
import { StoredFile } from '../common/utils/files.util';
import { DECIDERS, InsuranceCoreService, personSelect, Tx } from './insurance-core.service';
import { InsuranceSubjectsService } from './insurance-subjects.service';
import { AssessmentDto, ClaimDocumentDto, ClaimDto, ComplaintDto, DecideClaimDto, SettleClaimDto } from './insurance.dto';
import { coverEnd, dateOnly, day, daysBetween, dec, num, pkr, RISKS, todayPk, words } from './insurance.util';

const UNDECIDED: InsuranceClaimStatus[] = ['SUBMITTED', 'UNDER_REVIEW', 'INFO_REQUESTED', 'ASSESSMENT'];
export const OPEN_CLAIM: InsuranceClaimStatus[] = [...UNDECIDED, 'APPROVED', 'PARTIALLY_APPROVED'];
type Side = 'APPLICANT' | 'INSURER' | 'ADMIN';

@Injectable()
export class InsuranceClaimsService {
  constructor(private prisma: PrismaService, private core: InsuranceCoreService, private subjects: InsuranceSubjectsService) {}

  // ─── VIEWS ────────────────────────────────────────────────────────────────
  private static readonly listInclude = {
    institution: { select: { id: true, name: true, contactPhone: true, contactEmail: true } }, user: personSelect,
    policy: { select: { id: true, policyNumber: true, applicationNumber: true, category: true, commodity: true, quantityTons: true, sumInsured: true, coverFrom: true, coverTo: true, terms: true, receiptId: true, transportRequestId: true, plotId: true, quote: { select: { request: { select: { subject: true } } } } } },
  } as const;

  view(c: any, side: Side) {
    const terms = c.policy.terms as any;
    // The working figure stays with the insurer until there is a decision.
    const decided = !UNDECIDED.includes(c.status);
    return {
      id: c.id, claimNumber: c.claimNumber, status: c.status, statusNote: c.statusNote, basis: c.basis, incidentDate: c.incidentDate, incidentType: c.incidentType, location: c.location, description: c.description, estimatedLoss: num(c.estimatedLoss), insurer: c.institution,
      ...((side !== 'APPLICANT' || decided) && { assessedLoss: num(c.assessedLoss), assessmentNote: c.assessmentNote }), approvedAmount: num(c.approvedAmount), decisionReason: c.decisionReason, decidedAt: c.decidedAt, settlementAmount: num(c.settlementAmount), settlementReference: c.settlementReference, settledOn: c.settledOn, receivedAt: c.receivedAt, createdAt: c.createdAt,
      policy: { id: c.policy.id, policyNumber: c.policy.policyNumber, category: c.policy.category, commodity: c.policy.commodity, quantityTons: num(c.policy.quantityTons), sumInsured: num(c.policy.sumInsured), coverFrom: c.policy.coverFrom, coverTo: c.policy.coverTo, deductible: terms.deductible, exclusions: terms.exclusions, coverage: terms.coverage, claimsProcess: terms.claimsProcess, risks: terms.risks, subject: c.policy.quote?.request?.subject },
      ...(side !== 'APPLICANT' && { applicant: this.core.person(c.user), lateNotice: c.lateNotice, riskListed: (terms.risks ?? []).includes(c.incidentType) }),
      ...(c.documents && { documents: this.core.documents(side === 'APPLICANT' && !decided ? c.documents.filter((d: any) => d.kind !== 'ASSESSMENT') : c.documents) }), ...(c.events && { events: this.core.events(side === 'APPLICANT' ? c.events.map((e: any) => (e.type === 'ASSESSED' ? { ...e, note: null, data: null } : e)) : c.events) }),
    };
  }
  async listFor(where: any, side: Side) { return (await this.prisma.insuranceClaim.findMany({ where, orderBy: { createdAt: 'desc' }, take: 500, include: InsuranceClaimsService.listInclude })).map((c) => this.view(c, side)); }
  private load(id: string) { return this.prisma.insuranceClaim.findUnique({ where: { id }, include: { ...InsuranceClaimsService.listInclude, documents: true, events: { orderBy: { createdAt: 'asc' } } } }); }
  private async own(userId: string, id: string) {
    const c = await this.load(id);
    if (!c || c.userId !== userId) throw new NotFoundException('Claim not found');
    return c;
  }
  private async forInsurer(userId: string, id: string, decide = false) {
    // A suspended insurer must still handle claims on policies it already issued.
    const m = await this.core.insurer(userId, decide ? { roles: DECIDERS } : {});
    const c = await this.load(id);
    if (!c || c.institutionId !== m.institution.id) throw new NotFoundException('Claim not found');
    return { m, c };
  }
  async getForUser(userId: string, id: string) { return this.view(await this.own(userId, id), 'APPLICANT'); }
  async getForInsurer(userId: string, id: string) {
    const { m, c } = await this.forInsurer(userId, id);
    const others = await this.prisma.insuranceClaim.findMany({ where: { policyId: c.policyId, id: { not: id } }, select: { claimNumber: true, status: true, incidentDate: true, incidentType: true, approvedAmount: true } });
    return { ...this.view(c, 'INSURER'), assessedByMe: c.assessedById === userId, memberRole: m.memberRole, records: await this.subjects.records(c.policy), otherClaims: others.map((o) => ({ ...o, approvedAmount: num(o.approvedAmount) })) };
  }
  async getForAdmin(id: string) { const c = await this.load(id); if (!c) throw new NotFoundException('Claim not found'); return { ...this.view(c, 'ADMIN'), records: await this.subjects.records(c.policy) }; }
  async listForInsurer(userId: string) { const m = await this.core.insurer(userId); return this.listFor({ institutionId: m.institution.id }, 'INSURER'); }

  private tellUser(c: { id: string; userId: string }, title: string, body: string) { return this.core.send(this.core.toUser(c.userId, title, body, 'insuranceclaim', c.id)); }
  private async tellInsurer(c: { id: string; institutionId: string }, title: string, body: string) { return this.core.send(await this.core.toInsurer(c.institutionId, 'claims', title, body, 'insuranceclaim', c.id)); }

  // ─── CLAIMANT ─────────────────────────────────────────────────────────────
  async submit(userId: string, policyId: string, dto: ClaimDto, key?: string) {
    const p = await this.prisma.insurancePolicy.findUnique({ where: { id: policyId }, include: { loans: { where: { status: { in: ['ACTIVE', 'DEFAULTED'] } }, select: { applicationId: true, institutionId: true, loanNumber: true } } } });
    if (!p || p.userId !== userId) throw new NotFoundException('Policy not found');
    const prior = key && (await this.prisma.insuranceClaim.findUnique({ where: { policyId_clientRequestId: { policyId, clientRequestId: key } } }));
    if (prior) return this.getForUser(userId, prior.id);
    if (!p.issuedAt) throw new BadRequestException('You can claim only on a policy the insurer has issued.');
    const on = dateOnly(dto.incidentDate), end = coverEnd(p), today = todayPk();
    if (on > today) throw new BadRequestException('The incident date cannot be in the future.');
    if (on < p.coverFrom || on > end) throw new BadRequestException(`This policy covers incidents from ${day(p.coverFrom)} to ${day(end)}.`);
    if (![...RISKS[p.category], 'OTHER'].includes(dto.incidentType)) throw new BadRequestException('Choose what happened from the list.');
    const terms = p.terms as any;
    if (dto.basis === 'AREA_EVENT' && !terms.areaTrigger) throw new BadRequestException('This policy does not cover area-wide declarations. Claim for your own loss instead.');
    let id: string;
    try {
      id = await this.prisma.$transaction(async (tx) => {
        const c = await tx.insuranceClaim.create({
          data: {
            policyId, userId, institutionId: p.institutionId, basis: dto.basis, incidentDate: on, incidentType: dto.incidentType, location: dto.location.trim(), description: dto.description.trim(), estimatedLoss: dto.estimatedLoss,
            lateNotice: terms.claimNoticeDays != null && daysBetween(on, today) > terms.claimNoticeDays, clientRequestId: key || null,
          },
        });
        await tx.insuranceClaim.update({ where: { id: c.id }, data: { claimNumber: formatDocumentNumber('ICL', c.claimSeq, c.createdAt) } });
        await this.core.event(tx, { claimId: c.id, policyId }, 'SUBMITTED', 'APPLICANT', userId, null, { estimatedLoss: dto.estimatedLoss });
        return c.id;
      });
    } catch (e: any) {
      if (e?.code !== 'P2002') throw e;
      const same = key && (await this.prisma.insuranceClaim.findUnique({ where: { policyId_clientRequestId: { policyId, clientRequestId: key } } }));
      if (same) return this.getForUser(userId, same.id);
      throw new ConflictException('You already have a claim for this incident.');
    }
    const c = await this.own(userId, id);
    await this.tellInsurer(c, 'New insurance claim', `${c.claimNumber} on policy ${p.policyNumber}: ${words(c.incidentType)}, estimated loss ${pkr(+c.estimatedLoss)}.`);
    for (const l of p.loans) await this.core.send(await this.core.toBank(l.institutionId, l.applicationId, 'Claim on goods pledged to you', `${l.loanNumber}: a claim was made on policy ${p.policyNumber}.`));
    return this.view(c, 'APPLICANT');
  }
  async addDocument(userId: string, id: string, dto: ClaimDocumentDto, file?: StoredFile) {
    const c = await this.own(userId, id);
    if (!UNDECIDED.includes(c.status)) throw new BadRequestException('This claim has been decided.');
    if (c.documents.length >= 40) throw new BadRequestException('No more documents can be added.');
    if (dto.kind === 'CLAIM_PHOTO' && file?.mimetype && !file.mimetype.startsWith('image/')) throw new BadRequestException('A photograph must be a JPG or PNG.');
    await this.prisma.$transaction(async (tx) => {
      await this.core.addDocument(tx, { claimId: id }, dto.kind, dto.label, 'APPLICANT', userId, file);
      await this.core.event(tx, { claimId: id }, 'DOCUMENT_ADDED', 'APPLICANT', userId, dto.label);
    });
    return this.getForUser(userId, id);
  }
  async respond(userId: string, id: string, note: string) {
    const c = await this.own(userId, id);
    await this.change(id, ['INFO_REQUESTED'], { status: 'UNDER_REVIEW', statusNote: null }, 'INFO_PROVIDED', 'APPLICANT', userId, note);
    await this.tellInsurer(c, 'The claimant answered your question', `${c.claimNumber}: ${note.trim().slice(0, 200)}`);
    return this.getForUser(userId, id);
  }
  async withdraw(userId: string, id: string, note: string) {
    const c = await this.own(userId, id);
    await this.change(id, UNDECIDED, { status: 'WITHDRAWN', statusNote: note.trim() }, 'WITHDRAWN', 'APPLICANT', userId, note);
    await this.tellInsurer(c, 'Claim withdrawn', c.claimNumber!);
    return this.getForUser(userId, id);
  }
  async confirmReceived(userId: string, id: string) {
    const c = await this.own(userId, id);
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.insuranceClaim.updateMany({ where: { id, status: 'SETTLED', receivedAt: null }, data: { receivedAt: new Date() } });
      if (!r.count) throw new BadRequestException('There is no settlement to confirm.');
      await this.core.event(tx, { claimId: id }, 'SETTLEMENT_RECEIVED', 'APPLICANT', userId);
    });
    await this.tellInsurer(c, 'Settlement received', `${c.claimNumber}: the claimant confirmed the payment arrived.`);
    return this.getForUser(userId, id);
  }

  // ─── INSURER ──────────────────────────────────────────────────────────────
  private change(id: string, from: InsuranceClaimStatus[], data: any, type: string, party: 'APPLICANT' | 'INSURER', actorId: string, note?: string | null, extra?: any, before?: (tx: Tx) => Promise<unknown>) {
    return this.prisma.$transaction(async (tx) => {
      if (before) await before(tx);
      await this.core.move('insuranceClaim', tx, id, from, data);
      await this.core.event(tx, { claimId: id }, type, party, actorId, note, extra);
    });
  }
  async review(userId: string, id: string) {
    const { m, c } = await this.forInsurer(userId, id);
    await this.change(id, ['SUBMITTED'], { status: 'UNDER_REVIEW' }, 'UNDER_REVIEW', 'INSURER', userId);
    await this.tellUser(c, 'Your claim is being reviewed', `${m.institution.name} started reviewing ${c.claimNumber}.`);
    return this.getForInsurer(userId, id);
  }
  async requestInfo(userId: string, id: string, note: string) {
    const { m, c } = await this.forInsurer(userId, id);
    await this.change(id, ['SUBMITTED', 'UNDER_REVIEW', 'ASSESSMENT'], { status: 'INFO_REQUESTED', statusNote: note.trim() }, 'INFO_REQUESTED', 'INSURER', userId, note);
    await this.tellUser(c, 'The insurer needs more information', `${m.institution.name}, ${c.claimNumber}: ${note.trim().slice(0, 300)}`);
    return this.getForInsurer(userId, id);
  }
  async startAssessment(userId: string, id: string, note: string) {
    const { m, c } = await this.forInsurer(userId, id);
    await this.change(id, ['UNDER_REVIEW'], { status: 'ASSESSMENT', statusNote: note.trim() }, 'ASSESSMENT_ARRANGED', 'INSURER', userId, note);
    await this.tellUser(c, 'An inspection was arranged', `${m.institution.name}, ${c.claimNumber}: ${note.trim().slice(0, 300)}`);
    return this.getForInsurer(userId, id);
  }
  async assess(userId: string, id: string, dto: AssessmentDto, file?: StoredFile) {
    await this.forInsurer(userId, id);
    await this.prisma.$transaction(async (tx) => {
      if (file) await this.core.addDocument(tx, { claimId: id }, 'ASSESSMENT', 'Assessment report', 'INSURER', userId, file);
      await this.core.move('insuranceClaim', tx, id, ['ASSESSMENT'], { assessedLoss: dto.assessedLoss, assessmentNote: dto.note.trim(), assessedById: userId });
      await this.core.event(tx, { claimId: id }, 'ASSESSED', 'INSURER', userId, dto.note, { assessedLoss: dto.assessedLoss });
    });
    return this.getForInsurer(userId, id);
  }
  async decide(userId: string, id: string, dto: DecideClaimDto) {
    const { m, c } = await this.forInsurer(userId, id, true);
    const pays = dto.decision !== 'REJECT';
    const status: InsuranceClaimStatus = dto.decision === 'APPROVE' ? 'APPROVED' : pays ? 'PARTIALLY_APPROVED' : 'REJECTED';
    await this.change(id, pays ? ['ASSESSMENT'] : ['UNDER_REVIEW', 'ASSESSMENT'], { status, statusNote: null, approvedAmount: pays ? dto.amount : null, decisionReason: dto.reason.trim(), decidedAt: new Date(), decidedById: userId }, status, 'INSURER', userId, dto.reason, pays ? { amount: dto.amount } : undefined, async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "insurance_policies" WHERE "id" = ${c.policyId} FOR UPDATE`; // two claims on one policy cannot together pass the limit
      const now = await tx.insuranceClaim.findUniqueOrThrow({ where: { id } });
      if (!pays) return;
      if (!dto.amount) throw new BadRequestException('Enter the approved amount.');
      if (now.status === 'ASSESSMENT' && now.assessedLoss == null) throw new BadRequestException('Record the assessment first.');
      if (now.assessedById === userId) throw new ForbiddenException('Someone else at your company must decide a claim that you assessed.');
      const paid = await tx.insuranceClaim.aggregate({ where: { policyId: c.policyId, id: { not: id }, status: { in: ['APPROVED', 'PARTIALLY_APPROVED', 'SETTLED'] } }, _sum: { approvedAmount: true } });
      const left = dec(c.policy.sumInsured).sub(paid._sum.approvedAmount ?? 0);
      if (dec(dto.amount).gt(left)) throw new BadRequestException(`Only ${pkr(+left)} of the insured value is left on this policy.`);
    });
    await this.tellUser(c, dto.decision === 'REJECT' ? 'Your claim was refused' : 'Your claim was approved', `${m.institution.name}, ${c.claimNumber}: ${pays ? `${pkr(dto.amount!)}. ` : ''}${dto.reason.trim().slice(0, 300)}`);
    return this.getForInsurer(userId, id);
  }
  /** The insurer may look again, for example after a complaint. The earlier decision stays in the history. */
  async reopen(userId: string, id: string, note: string) {
    const { m, c } = await this.forInsurer(userId, id, true);
    try {
      await this.change(id, ['REJECTED', 'APPROVED', 'PARTIALLY_APPROVED'], { status: 'UNDER_REVIEW', approvedAmount: null, decisionReason: null, decidedAt: null, decidedById: null, assessedLoss: null, assessmentNote: null, assessedById: null }, 'REOPENED', 'INSURER', userId, note);
    } catch (e: any) { if (e?.code === 'P2002') throw new ConflictException('There is a newer claim for the same incident.'); throw e; }
    await this.tellUser(c, 'Your claim was reopened', `${m.institution.name}, ${c.claimNumber}: ${note.trim().slice(0, 300)}`);
    return this.getForInsurer(userId, id);
  }
  async settle(userId: string, id: string, dto: SettleClaimDto) {
    const { m, c } = await this.forInsurer(userId, id, true);
    const on = dateOnly(dto.paidOn);
    if (on > todayPk()) throw new BadRequestException('The payment date cannot be in the future.');
    if (!c.approvedAmount || !dec(dto.amount).eq(c.approvedAmount)) throw new BadRequestException(c.approvedAmount ? `The approved amount is ${pkr(+c.approvedAmount)}.` : 'This claim has not been approved.');
    if (on < todayPk(c.decidedAt!)) throw new BadRequestException('The payment date cannot be before the decision.');
    await this.change(id, ['APPROVED', 'PARTIALLY_APPROVED'], { status: 'SETTLED', settlementAmount: dto.amount, settlementReference: dto.reference.trim(), settledOn: on, settledById: userId }, 'SETTLED', 'INSURER', userId, null, { amount: dto.amount, reference: dto.reference.trim() });
    await this.tellUser(c, 'Your claim was paid', `${m.institution.name} recorded paying ${pkr(dto.amount)} for ${c.claimNumber}, reference ${dto.reference.trim()}. Confirm when you receive it.`);
    return this.getForInsurer(userId, id);
  }

  // ─── COMPLAINTS ───────────────────────────────────────────────────────────
  private complaintView(x: any, side: Side) {
    return {
      id: x.id, complaintNumber: x.complaintNumber, subject: x.subject, description: x.description, status: x.status, insurerReply: x.insurerReply, insurerReplyAt: x.insurerReplyAt, resolution: x.resolution, resolvedAt: x.resolvedAt, createdAt: x.createdAt, policyId: x.policyId, claimId: x.claimId,
      policyNumber: x.policy.policyNumber ?? x.policy.applicationNumber, claimNumber: x.claim?.claimNumber ?? null, insurer: x.policy.institution.name, ...(side !== 'APPLICANT' && { applicant: this.core.person(x.policy.user) }),
    };
  }
  async complaints(where: any, side: Side) {
    const rows = await this.prisma.insuranceComplaint.findMany({ where, orderBy: { createdAt: 'desc' }, take: 300, include: { claim: { select: { claimNumber: true } }, policy: { select: { policyNumber: true, applicationNumber: true, institution: { select: { name: true } }, user: personSelect } } } });
    return rows.map((x) => this.complaintView(x, side));
  }
  async complaintsForInsurer(userId: string) { const m = await this.core.insurer(userId); return this.complaints({ policy: { institutionId: m.institution.id } }, 'INSURER'); }

  async complain(userId: string, policyId: string, dto: ComplaintDto) {
    const p = await this.prisma.insurancePolicy.findUnique({ where: { id: policyId } });
    if (!p || p.userId !== userId) throw new NotFoundException('Policy not found');
    if (dto.claimId && !(await this.prisma.insuranceClaim.count({ where: { id: dto.claimId, policyId } }))) throw new NotFoundException('Claim not found');
    if ((await this.prisma.insuranceComplaint.count({ where: { policyId, status: 'OPEN' } })) >= 3) throw new BadRequestException('Your open complaints on this policy must be answered first.');
    const row = await this.prisma.$transaction(async (tx) => {
      const x = await tx.insuranceComplaint.create({ data: { policyId, claimId: dto.claimId ?? null, userId, subject: dto.subject.trim(), description: dto.description.trim() } });
      await this.core.event(tx, { policyId, claimId: dto.claimId }, 'COMPLAINT', 'APPLICANT', userId, dto.subject);
      return tx.insuranceComplaint.update({ where: { id: x.id }, data: { complaintNumber: formatDocumentNumber('ICP', x.complaintSeq, x.createdAt) } });
    });
    const body = `${row.complaintNumber} on ${p.policyNumber ?? p.applicationNumber}: ${row.subject}`;
    await this.core.send([...(await this.core.toInsurer(p.institutionId, 'complaints', 'New complaint', body, 'insurancepolicy', policyId)), ...(await this.core.toAdmins('New insurance complaint', body, 'insurancepolicy', policyId))]);
    return (await this.complaints({ id: row.id }, 'APPLICANT'))[0];
  }
  async replyToComplaint(userId: string, id: string, note: string) {
    const m = await this.core.insurer(userId);
    const x = await this.prisma.insuranceComplaint.findUnique({ where: { id }, include: { policy: true } });
    if (!x || x.policy.institutionId !== m.institution.id) throw new NotFoundException('Complaint not found');
    const r = await this.prisma.insuranceComplaint.updateMany({ where: { id, status: 'OPEN' }, data: { insurerReply: note.trim(), insurerReplyAt: new Date() } });
    if (!r.count) throw new BadRequestException('This complaint is closed.');
    await this.core.send([this.core.toUser(x.userId, 'The insurer answered your complaint', `${x.complaintNumber}: ${note.trim().slice(0, 300)}`, 'insurancepolicy', x.policyId), ...(await this.core.toAdmins('Insurer answered a complaint', x.complaintNumber!, 'insurancepolicy', x.policyId))]);
    return (await this.complaints({ id }, 'INSURER'))[0];
  }
  /** Closes the follow-up. It cannot change a policy or a claim. */
  async resolveComplaint(adminId: string, id: string, note: string) {
    const x = await this.prisma.insuranceComplaint.findUnique({ where: { id }, include: { policy: true } });
    if (!x) throw new NotFoundException('Complaint not found');
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.insuranceComplaint.updateMany({ where: { id, status: 'OPEN' }, data: { status: 'RESOLVED', resolution: note.trim(), resolvedAt: new Date(), resolvedById: adminId } });
      if (!r.count) throw new BadRequestException('This complaint is already closed.');
      await tx.auditLog.create({ data: { userId: adminId, action: 'insurance_complaint_closed', entityType: 'insurance_policy', entityId: x.policyId, details: { complaint: x.complaintNumber, note: note.trim() } } });
    });
    await this.core.send([this.core.toUser(x.userId, 'Your complaint was closed', `${x.complaintNumber}: ${note.trim().slice(0, 300)}`, 'insurancepolicy', x.policyId), ...(await this.core.toInsurer(x.policy.institutionId, 'complaints', 'Complaint closed', `${x.complaintNumber}: ${note.trim().slice(0, 200)}`, 'insurancepolicy', x.policyId))]);
    return (await this.complaints({ id }, 'ADMIN'))[0];
  }
}
