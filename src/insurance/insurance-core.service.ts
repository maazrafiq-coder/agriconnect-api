// Shared by quotations, policies and claims: who may see what, the permanent history, documents and notifications.
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InstitutionMemberRole, NotificationType, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../common/storage/storage.service';
import { NotificationsService, NotifyInput } from '../notifications/notifications.service';
import { destination, EntityType } from '../notifications/destinations';
import { InstitutionsService } from '../institutions/institutions.service';
import { formatAgriConnectId } from '../common/utils/agri-connect-id.util';
import { documentData, StoredFile } from '../common/utils/files.util';
import { recordAudit } from '../common/utils/audit.util';
import { words } from './insurance.util';

export type Tx = Prisma.TransactionClient;
export type Actor = { id: string; role: string };
export type Party = 'APPLICANT' | 'INSURER' | 'ADMIN' | 'SYSTEM';
export type InsurerTab = 'quotations' | 'policies' | 'claims' | 'complaints';
export const DECIDERS: InstitutionMemberRole[] = ['APPROVER', 'MANAGER'];
type Ref = { quoteId?: string; policyId?: string; claimId?: string };
export const personSelect = { select: { id: true, agriConnectSeq: true, role: true, phoneNumber: true, email: true, kycStatus: true, profile: { select: { fullName: true, businessName: true, city: true, province: true } } } } as const;

@Injectable()
export class InsuranceCoreService {
  constructor(private prisma: PrismaService, private storage: StorageService, private notifications: NotificationsService, private institutions: InstitutionsService) {}

  // ─── ACCESS ───────────────────────────────────────────────────────────────
  async insurer(userId: string, opts: { roles?: InstitutionMemberRole[]; business?: boolean } = {}) {
    return this.institutions.requireMember(userId, { type: 'INSURER', ...opts });
  }
  person(u: any) {
    return { name: u.profile?.fullName ?? 'AgriConnect member', businessName: u.profile?.businessName ?? null, agriConnectId: formatAgriConnectId(u.agriConnectSeq), role: u.role, phone: u.phoneNumber, email: u.email, city: u.profile?.city ?? null, verified: u.kycStatus === 'APPROVED' };
  }

  // ─── HISTORY ──────────────────────────────────────────────────────────────
  event(tx: Tx, ref: Ref, type: string, actorParty: Party, actorId: string | null, note?: string | null, data?: any) {
    return tx.insuranceEvent.create({ data: { ...ref, type, actorParty, actorId, note: note?.trim() || null, data } });
  }
  /** History for one side: the names of individual staff are never shown to the applicant. */
  events(rows: any[]) { return rows.map(({ id, type, actorParty, note, data, createdAt }) => ({ id, type, actorParty, note, data, createdAt })); }

  /** Moves a record on, or fails when somebody else already did. */
  async move(model: 'insuranceQuote' | 'insurancePolicy' | 'insuranceClaim', tx: Tx, id: string, from: string[], data: any) {
    const table: any = tx[model];
    const r = await table.updateMany({ where: { id, status: { in: from } }, data });
    if (r.count) return;
    const now = await table.findUnique({ where: { id }, select: { status: true } });
    throw new ConflictException(`This is now ${words(now?.status ?? 'unavailable')}, so this is not possible. Refresh and try again.`);
  }

  // ─── NOTIFICATIONS ────────────────────────────────────────────────────────
  toUser(userId: string, title: string, body: string, entityType: EntityType, entityId: string): NotifyInput {
    return { userId, type: NotificationType.INSURANCE_UPDATE, title, body, data: destination('/insurance', { tab: 'my', entityType, entityId }) };
  }
  async toInsurer(institutionId: string, tab: InsurerTab, title: string, body: string, entityType: EntityType, entityId: string, roles?: InstitutionMemberRole[]): Promise<NotifyInput[]> {
    const ids = await this.institutions.staffIds(institutionId, roles);
    return ids.map((userId) => ({ userId, type: NotificationType.INSURANCE_UPDATE, title, body, data: destination('/insurer-portal', { tab, entityType, entityId }) }));
  }
  /** Staff of a bank whose loan relies on the policy. */
  async toBank(institutionId: string, applicationId: string, title: string, body: string): Promise<NotifyInput[]> {
    const ids = await this.institutions.staffIds(institutionId);
    return ids.map((userId) => ({ userId, type: NotificationType.INSURANCE_UPDATE, title, body, data: destination('/bank-portal', { tab: 'loans', entityType: 'loan', entityId: applicationId }) }));
  }
  async toAdmins(title: string, body: string, entityType: EntityType, entityId: string): Promise<NotifyInput[]> {
    const rows = await this.prisma.user.findMany({ where: { role: 'ADMIN', isActive: true }, select: { id: true } });
    return rows.map((a) => ({ userId: a.id, type: NotificationType.INSURANCE_UPDATE, title, body, data: destination('/admin', { tab: 'insurance', entityType, entityId }) }));
  }
  send(items: NotifyInput | NotifyInput[]) { return this.notifications.notifyMany([items].flat()); }
  /** Claims a key first, so a restart or a second server never sends a reminder twice. */
  async once(key: string, make: () => NotifyInput[] | Promise<NotifyInput[]>) {
    const claimed = await this.prisma.reminderLog.createMany({ data: [{ key }], skipDuplicates: true });
    if (claimed.count) await this.send(await make());
    return claimed.count;
  }

  // ─── DOCUMENTS ────────────────────────────────────────────────────────────
  addDocument(tx: Tx, ref: { requestId?: string; policyId?: string; paymentId?: string; claimId?: string }, kind: string, label: string, by: 'APPLICANT' | 'INSURER', userId: string, file: StoredFile | undefined) {
    return tx.insuranceDocument.create({ data: { ...ref, ...documentData(file), kind, label: label.trim(), uploadedBy: by, uploadedById: userId } });
  }
  documents(rows: any[] | undefined) { return (rows ?? []).map(({ id, kind, label, fileName, uploadedBy, createdAt }) => ({ id, kind, label, fileName, uploadedBy, createdAt })); }

  /** The applicant, staff of an insurer that received it, or an administrator (recorded). Everyone else gets "not found". */
  async documentUrl(user: Actor, id: string) {
    const d = await this.prisma.insuranceDocument.findUnique({
      where: { id },
      include: {
        request: { select: { userId: true, quotes: { select: { institutionId: true } } } }, claim: { select: { userId: true, institutionId: true } },
        policy: { select: { userId: true, institutionId: true } }, payment: { select: { policy: { select: { userId: true, institutionId: true } } } },
      },
    });
    const policy = d?.policy ?? d?.payment?.policy ?? d?.claim;
    const ownerId = policy?.userId ?? d?.request?.userId;
    const insurers = policy ? [policy.institutionId] : (d?.request?.quotes ?? []).map((q) => q.institutionId);
    let allowed = !!d && ownerId === user.id;
    if (d && user.role === 'INSURANCE') allowed = insurers.includes((await this.insurer(user.id)).institution.id);
    if (d && user.role === 'ADMIN') { allowed = true; await recordAudit(this.prisma, user.id, 'insurance_document_viewed', 'insurance_document', id); }
    if (!d || !allowed) throw new NotFoundException('Document not found');
    return { url: await this.storage.getPresignedUrl(d.s3Key, 300), fileName: d.fileName, mimeType: d.mimeType };
  }
}
