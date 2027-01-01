// Banks and insurers: their profile, licence documents, staff and AgriConnect's approval.
//
// Two approvals are needed before an institution can do business: the person's own account (KYC, as for everyone)
// and the institution. requireMember() is the one check every bank and insurer action goes through.
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Institution, InstitutionMemberRole, InstitutionStatus, InstitutionType, NotificationType, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../common/storage/storage.service';
import { NotificationsService } from '../notifications/notifications.service';
import { destination } from '../notifications/destinations';
import { documentData, StoredFile } from '../common/utils/files.util';
import { formatAgriConnectId } from '../common/utils/agri-connect-id.util';
import { AddMemberDto, DecideInstitutionDto, DocumentDto, ReviewDocumentDto, SaveInstitutionDto, UpdateMemberDto } from './institutions.dto';

export interface Member { institution: Institution; memberRole: InstitutionMemberRole; userId: string }
const TYPE_BY_ROLE: Record<string, InstitutionType> = { BANK: 'BANK', INSURANCE: 'INSURER' };
const KIND: Record<InstitutionType, string> = { BANK: 'bank', INSURER: 'insurance company' };
const portal = (type: InstitutionType, tab: 'overview' | 'institution') => (tab === 'overview' ? destination(type === 'BANK' ? '/bank-portal' : '/insurer-portal', { tab: 'overview' }) : destination(type === 'BANK' ? '/bank-portal' : '/insurer-portal', { tab: 'institution' }));
const EDITABLE: InstitutionStatus[] = ['DRAFT', 'INFO_REQUESTED', 'REJECTED'];
const memberInclude = { user: { select: { id: true, agriConnectSeq: true, email: true, phoneNumber: true, isActive: true, kycStatus: true, profile: { select: { fullName: true } } } } };

@Injectable()
export class InstitutionsService {
  constructor(private prisma: PrismaService, private storage: StorageService, private notifications: NotificationsService) {}

  // ─── ACCESS ───────────────────────────────────────────────────────────────
  /**
   * The caller's institution, or a refusal.
   *   business: true  - new business (publish, approve, disburse): the institution must be approved, not suspended, with a valid licence
   *   business: false - existing loans (record payments, settle): a suspended bank may still finish these
   *   roles           - which staff may do it
   */
  async requireMember(userId: string, opts: { roles?: InstitutionMemberRole[]; business?: boolean; type?: InstitutionType } = {}): Promise<Member> {
    const m = await this.prisma.institutionMember.findUnique({ where: { userId }, include: { institution: true } });
    if (!m || !m.isActive || (opts.type && m.institution.type !== opts.type)) throw new ForbiddenException(`You are not an active member of ${opts.type === 'INSURER' ? 'an insurance company' : 'a bank'} on AgriConnect.`);
    const i = m.institution;
    if (opts.business) {
      if (i.status !== 'APPROVED') throw new ForbiddenException(i.status === 'SUSPENDED' ? 'Your institution is suspended, so it cannot take on new business.' : 'AgriConnect must approve your institution before you can do this.');
      if (i.licenceExpiresAt <= new Date()) throw new ForbiddenException('Your institution\'s licence has expired. Contact AgriConnect to update it.');
    } else if (!['APPROVED', 'SUSPENDED'].includes(i.status)) {
      throw new ForbiddenException('AgriConnect must approve your institution before you can do this.');
    }
    if (opts.roles && !opts.roles.includes(m.memberRole)) {
      throw new ForbiddenException(`Only ${opts.roles.map((r) => (r === 'APPROVER' ? 'an approver' : r === 'MANAGER' ? 'a manager' : 'a preparer')).join(' or ')} can do this.`);
    }
    return { institution: i, memberRole: m.memberRole, userId };
  }

  private async membership(userId: string, manager = false) {
    const m = await this.prisma.institutionMember.findUnique({ where: { userId }, include: { institution: true } });
    if (!m || !m.isActive) throw new NotFoundException('You are not part of an institution yet.');
    if (manager && m.memberRole !== 'MANAGER') throw new ForbiddenException('Only a manager can change these details.');
    return m;
  }

  private audit(tx: Prisma.TransactionClient, userId: string, action: string, id: string, details: any = {}) {
    return tx.auditLog.create({ data: { userId, action, entityType: 'institution', entityId: id, details } });
  }

  // ─── OWN INSTITUTION ──────────────────────────────────────────────────────
  async mine(userId: string) {
    const m = await this.prisma.institutionMember.findUnique({ where: { userId } });
    if (!m || !m.isActive) return { institution: null, memberRole: null };
    const institution = await this.prisma.institution.findUnique({
      where: { id: m.institutionId },
      include: { members: { include: memberInclude, orderBy: { createdAt: 'asc' } }, documents: { where: { removedAt: null }, orderBy: { createdAt: 'desc' } } },
    });
    return { memberRole: m.memberRole, institution: this.shape(institution) };
  }

  private shape(i: any) {
    return {
      ...i,
      documents: i.documents?.map(({ s3Key, ...d }: any) => d),
      members: i.members?.map((m: any) => ({
        id: m.id, userId: m.userId, memberRole: m.memberRole, isActive: m.isActive, joinedAt: m.createdAt,
        name: m.user.profile?.fullName ?? 'Member', agriConnectId: formatAgriConnectId(m.user.agriConnectSeq), contact: m.user.email ?? m.user.phoneNumber,
      })),
    };
  }

  private check(dto: SaveInstitutionDto, type: InstitutionType) {
    if (!dto.offersConventional && !dto.offersIslamic) throw new BadRequestException(type === 'BANK' ? 'Choose conventional financing, Islamic financing or both.' : 'Choose conventional insurance, takaful or both.');
    const expires = new Date(dto.licenceExpiresAt);
    if (expires <= new Date()) throw new BadRequestException('The licence has already expired.');
    return { ...dto, name: dto.name.trim(), licenceNumber: dto.licenceNumber.trim().toUpperCase(), licenceExpiresAt: expires };
  }

  async create(userId: string, role: string, dto: SaveInstitutionDto) {
    const type = TYPE_BY_ROLE[role];
    if (!type) throw new ForbiddenException('Only a bank or insurance company account can register an institution.');
    const data = this.check(dto, type);
    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const i = await tx.institution.create({ data: { ...data, type, createdById: userId, members: { create: { userId, memberRole: 'MANAGER', addedById: userId } } } });
        await this.audit(tx, userId, 'institution_created', i.id, { name: i.name, type });
        return i;
      });
      return created;
    } catch (e: any) {
      if (e?.code === 'P2002') throw new ConflictException('You already belong to an institution, or this licence number is already registered.');
      throw e;
    }
  }

  async update(userId: string, dto: SaveInstitutionDto) {
    const m = await this.membership(userId, true);
    if (!EDITABLE.includes(m.institution.status)) throw new BadRequestException('These details were reviewed by AgriConnect. Contact support to change them.');
    const data = this.check(dto, m.institution.type);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const i = await tx.institution.update({ where: { id: m.institutionId }, data });
        await this.audit(tx, userId, 'institution_updated', i.id);
        return i;
      });
    } catch (e: any) {
      if (e?.code === 'P2002') throw new ConflictException('This licence number is already registered.');
      throw e;
    }
  }

  async submit(userId: string) {
    const m = await this.membership(userId, true);
    if (!EDITABLE.includes(m.institution.status)) throw new BadRequestException('This application has already been submitted.');
    const docs = await this.prisma.institutionDocument.count({ where: { institutionId: m.institutionId, removedAt: null, status: { not: 'REJECTED' } } });
    if (!docs) throw new BadRequestException('Upload your licence before submitting.');
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.institution.updateMany({ where: { id: m.institutionId, status: { in: EDITABLE } }, data: { status: 'SUBMITTED', submittedAt: new Date(), statusNote: null } });
      if (!r.count) throw new BadRequestException('This application has already been submitted.');
      await this.audit(tx, userId, 'institution_submitted', m.institutionId);
    });
    const admins = await this.prisma.user.findMany({ where: { role: 'ADMIN', isActive: true }, select: { id: true } });
    await this.notifications.notifyMany(admins.map((a) => ({
      userId: a.id, type: NotificationType.SYSTEM, title: m.institution.type === 'BANK' ? 'Bank waiting for approval' : 'Insurer waiting for approval', body: `${m.institution.name} submitted its licence documents for review.`,
      data: destination('/admin', { tab: 'institutions', entityType: 'institution', entityId: m.institutionId }),
    })));
    return this.mine(userId);
  }

  // ─── DOCUMENTS ────────────────────────────────────────────────────────────
  async addDocument(userId: string, dto: DocumentDto, file: StoredFile | undefined) {
    const m = await this.membership(userId, true);
    const data = documentData(file);
    const doc = await this.prisma.institutionDocument.create({
      data: { ...data, institutionId: m.institutionId, docType: dto.docType.trim(), expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null, uploadedById: userId },
    });
    const { s3Key, ...rest } = doc;
    return rest;
  }

  async removeDocument(userId: string, docId: string) {
    const m = await this.membership(userId, true);
    if (!EDITABLE.includes(m.institution.status)) throw new BadRequestException('Submitted documents are kept as part of the review.');
    const r = await this.prisma.institutionDocument.updateMany({ where: { id: docId, institutionId: m.institutionId, removedAt: null }, data: { removedAt: new Date() } });
    if (!r.count) throw new NotFoundException('Document not found');
    return { removed: true };
  }

  async documentUrl(user: { id: string; role: string }, docId: string) {
    const doc = await this.prisma.institutionDocument.findFirst({ where: { id: docId, removedAt: null } });
    const staff = user.role === 'ADMIN';
    const mine = doc && !staff && (await this.prisma.institutionMember.findFirst({ where: { userId: user.id, isActive: true, institutionId: doc.institutionId } }));
    if (!doc || (!staff && !mine)) throw new NotFoundException('Document not found');
    return { url: await this.storage.getPresignedUrl(doc.s3Key, 300), fileName: doc.fileName, mimeType: doc.mimeType };
  }

  // ─── STAFF ────────────────────────────────────────────────────────────────
  async addMember(userId: string, dto: AddMemberDto) {
    const m = await this.membership(userId, true);
    const id = dto.identifier.trim();
    const seq = /^AGC-?0*(\d+)$/i.exec(id)?.[1];
    const role = Object.keys(TYPE_BY_ROLE).find((r) => TYPE_BY_ROLE[r] === m.institution.type) as any;
    const person = await this.prisma.user.findFirst({
      where: { role, isActive: true, kycStatus: 'APPROVED', OR: [{ email: { equals: id, mode: 'insensitive' } }, { phoneNumber: id }, ...(seq ? [{ agriConnectSeq: Number(seq) }] : [])] },
      select: { id: true },
    });
    // One answer for "no such account", "not approved" and "belongs to another institution", so accounts cannot be probed.
    const refuse = () => new BadRequestException(`That person cannot be added. They need their own approved ${KIND[m.institution.type]} account on AgriConnect, and must not belong to another institution.`);
    if (!person) throw refuse();
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.institutionMember.create({ data: { institutionId: m.institutionId, userId: person.id, memberRole: dto.memberRole, addedById: userId } });
        await this.audit(tx, userId, 'institution_member_added', m.institutionId, { memberUserId: person.id, memberRole: dto.memberRole });
      });
    } catch (e: any) { if (e?.code === 'P2002') throw refuse(); throw e; }
    await this.notifications.notify({
      userId: person.id, type: NotificationType.SYSTEM, title: `You were added to ${m.institution.name}`, body: `Your role is ${dto.memberRole.toLowerCase()}.`, data: portal(m.institution.type, 'overview'),
    });
    return this.mine(userId);
  }

  async updateMember(userId: string, memberId: string, dto: UpdateMemberDto) {
    const m = await this.membership(userId, true);
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "institutions" WHERE "id" = ${m.institutionId} FOR UPDATE`;
      const target = await tx.institutionMember.findFirst({ where: { id: memberId, institutionId: m.institutionId } });
      if (!target) throw new NotFoundException('Member not found');
      await tx.institutionMember.update({ where: { id: memberId }, data: { memberRole: dto.memberRole, isActive: dto.isActive } });
      if (!(await tx.institutionMember.count({ where: { institutionId: m.institutionId, memberRole: 'MANAGER', isActive: true } }))) {
        throw new BadRequestException('An institution needs at least one active manager.');
      }
      await this.audit(tx, userId, 'institution_member_changed', m.institutionId, { memberUserId: target.userId, before: { memberRole: target.memberRole, isActive: target.isActive }, after: { ...dto } });
    });
    return this.mine(userId);
  }

  /** Everyone at an institution who should hear about something. */
  async staffIds(institutionId: string, roles?: InstitutionMemberRole[]) {
    const rows = await this.prisma.institutionMember.findMany({ where: { institutionId, isActive: true, ...(roles && { memberRole: { in: roles } }) }, select: { userId: true } });
    return rows.map((r) => r.userId);
  }

  // ─── ADMIN ────────────────────────────────────────────────────────────────
  async adminList(status?: InstitutionStatus) {
    const rows = await this.prisma.institution.findMany({
      where: { ...(status && { status }) }, orderBy: [{ submittedAt: 'desc' }, { createdAt: 'desc' }], take: 200,
      include: { _count: { select: { members: true, documents: true, loanProducts: true, loans: true, insuranceProducts: true, insurancePolicies: true } } },
    });
    return rows;
  }

  async adminGet(id: string) {
    const i = await this.prisma.institution.findUnique({
      where: { id }, include: { members: { include: memberInclude, orderBy: { createdAt: 'asc' } }, documents: { where: { removedAt: null }, orderBy: { createdAt: 'desc' } } },
    });
    if (!i) throw new NotFoundException('Institution not found');
    const history = await this.prisma.auditLog.findMany({ where: { entityType: 'institution', entityId: id }, orderBy: { createdAt: 'desc' }, take: 50 });
    return { ...this.shape(i), history };
  }

  async adminDecide(adminId: string, id: string, dto: DecideInstitutionDto) {
    const rule = {
      APPROVE: { from: ['SUBMITTED'], to: 'APPROVED', title: 'Your institution is approved' },
      REJECT: { from: ['SUBMITTED', 'INFO_REQUESTED'], to: 'REJECTED', title: 'Your institution was not approved' },
      REQUEST_INFO: { from: ['SUBMITTED'], to: 'INFO_REQUESTED', title: 'More information needed' },
      SUSPEND: { from: ['APPROVED'], to: 'SUSPENDED', title: 'Your institution is suspended' },
      REINSTATE: { from: ['SUSPENDED'], to: 'APPROVED', title: 'Your institution is active again' },
    }[dto.action] as { from: InstitutionStatus[]; to: InstitutionStatus; title: string };
    const note = dto.note?.trim() || null;
    if (['REJECT', 'REQUEST_INFO', 'SUSPEND'].includes(dto.action) && (!note || note.length < 5)) throw new BadRequestException('Give a reason. The institution will see it.');
    const i = await this.prisma.institution.findUnique({ where: { id } });
    if (!i) throw new NotFoundException('Institution not found');
    if (rule.to === 'APPROVED') {
      if (i.licenceExpiresAt <= new Date()) throw new BadRequestException('The licence on record has expired.');
      const accepted = await this.prisma.institutionDocument.count({ where: { institutionId: id, removedAt: null, status: 'ACCEPTED' } });
      if (!accepted) throw new BadRequestException('Review the documents and accept at least the licence first.');
    }
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.institution.updateMany({ where: { id, status: { in: rule.from } }, data: { status: rule.to, statusNote: note, decidedAt: new Date(), decidedById: adminId } });
      if (!r.count) throw new BadRequestException(`This is not possible while the institution is ${i.status.toLowerCase().replace(/_/g, ' ')}.`);
      await this.audit(tx, adminId, `institution_${dto.action.toLowerCase()}`, id, { from: i.status, to: rule.to, note });
    });
    const staff = await this.staffIds(id, ['MANAGER']);
    await this.notifications.notifyMany(staff.map((userId) => ({
      userId, type: NotificationType.SYSTEM, title: rule.title, body: note ?? (rule.to === 'APPROVED' ? `You can now publish ${i.type === 'BANK' ? 'financing' : 'insurance'} products.` : i.name), data: portal(i.type, 'institution'),
    })));
    return this.adminGet(id);
  }

  async adminReviewDocument(adminId: string, docId: string, dto: ReviewDocumentDto) {
    const doc = await this.prisma.institutionDocument.findFirst({ where: { id: docId, removedAt: null } });
    if (!doc) throw new NotFoundException('Document not found');
    if (dto.status === 'REJECTED' && !dto.note?.trim()) throw new BadRequestException('Say what is wrong with this document.');
    await this.prisma.$transaction(async (tx) => {
      await tx.institutionDocument.update({ where: { id: docId }, data: { status: dto.status, reviewNote: dto.note?.trim() || null, reviewedById: adminId, reviewedAt: new Date() } });
      await this.audit(tx, adminId, 'institution_document_reviewed', doc.institutionId, { docId, docType: doc.docType, status: dto.status, note: dto.note });
    });
    return this.adminGet(doc.institutionId);
  }

  /** A renewed licence after approval: only AgriConnect changes the recorded date, having seen the document. */
  async adminRenewLicence(adminId: string, id: string, expiresAt: string) {
    const date = new Date(expiresAt);
    if (isNaN(+date) || date <= new Date()) throw new BadRequestException('Enter a future expiry date.');
    const i = await this.prisma.institution.findUnique({ where: { id } });
    if (!i) throw new NotFoundException('Institution not found');
    await this.prisma.$transaction(async (tx) => {
      await tx.institution.update({ where: { id }, data: { licenceExpiresAt: date } });
      await this.audit(tx, adminId, 'institution_licence_renewed', id, { from: i.licenceExpiresAt, to: date });
    });
    return this.adminGet(id);
  }
}
