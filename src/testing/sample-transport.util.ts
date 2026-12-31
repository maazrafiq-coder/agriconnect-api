import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { NotificationType } from '@prisma/client';
import { destination } from '../notifications/destinations';

// Lab improvements M4 - the transport request that carries a test sample to the laboratory.
// It is an ordinary TransportRequest (same quotes, tracking, invoice) linked by testingRequestId. Its status never
// moves the test on: the laboratory confirms receiving the sample itself.

// Call inside the transaction that books: the row lock keeps the test from being cancelled or collected meanwhile.
export async function assertSampleTransport(tx: any, testingRequestId: string, userId: string) {
  await tx.$queryRaw`SELECT "id" FROM "testing_requests" WHERE "id" = ${testingRequestId} FOR UPDATE`;
  const t = await tx.testingRequest.findUnique({ where: { id: testingRequestId } });
  if (!t || (t.requesterId !== userId && t.agencyId !== userId)) throw new NotFoundException('Test request not found');
  if (t.sampleArrangedBy === 'LAB' && t.agencyId === userId && !t.sampleMethod) throw new BadRequestException('Choose how you will collect the sample first');
  if (t.sampleMethod !== 'TRANSPORT') throw new BadRequestException('This test was not requested with a transport service for the sample');
  if ((t.sampleArrangedBy === 'LAB' ? t.agencyId : t.requesterId) !== userId) {
    throw new ForbiddenException(t.sampleArrangedBy === 'LAB' ? 'The laboratory arranges transport for this sample' : 'The requester arranges transport for this sample');
  }
  if (t.status === 'ASSIGNED') return;
  if (['SAMPLE_COLLECTED', 'IN_PROGRESS', 'COMPLETED'].includes(t.status)) throw new BadRequestException('The laboratory already has this sample');
  if (['CANCELLED', 'SELLER_REJECTED', 'LAB_REJECTED'].includes(t.status)) throw new BadRequestException('This test request is closed');
  throw new BadRequestException('Sample transport can be requested once the quotation is approved');
}

// At most one row matches (partial unique index transport_requests_one_active_per_test).
export const SAMPLE_TRANSPORT = {
  where: { status: { not: 'CANCELLED' as const } },
  select: { id: true, requestNumber: true, status: true, statusBeforeDispute: true, providerId: true, provider: { select: { companyName: true } } },
};

// What the buyer and the laboratory both see on the test. Prices, quotes, driver details and disputes stay with the
// two parties of the transport request.
export function sampleTransportView(rows?: any[] | null) {
  const t = rows?.[0];
  if (!t) return null;
  let status = t.status === 'DISPUTED' ? t.statusBeforeDispute || 'DELIVERED' : t.status;
  if (status === 'COMPLETED') status = 'DELIVERED';
  if (['REQUESTED', 'QUOTED'].includes(status)) status = t.provider ? 'ARRANGING' : 'NEEDS_TRANSPORTER';
  return { id: t.id, requestNumber: t.requestNumber, status, transporter: t.provider?.companyName ?? null };
}

// The seller only needs to know who will collect and how far it is, not the reference or that a transporter declined.
export function sellerTransport(rows?: any[] | null) {
  const v = sampleTransportView(rows);
  return v && { status: v.status === 'NEEDS_TRANSPORTER' ? 'ARRANGING' : v.status, transporter: v.transporter };
}

export function withSampleTransport<T extends { transportRequests?: any[] }>(r: T) {
  const { transportRequests, ...rest } = r;
  return { ...rest, sampleTransport: sampleTransportView(transportRequests) };
}

// Keeps the people waiting for the sample informed. The booker is skipped (the transport flow already tells them).
export async function notifySampleParties(
  prisma: any, notifications: any, r: { testingRequestId?: string | null; requesterId: string }, title: string, body: string, opts: { seller?: boolean } = {},
) {
  if (!r.testingRequestId) return;
  const t = await prisma.testingRequest.findUnique({ where: { id: r.testingRequestId } });
  if (!t) return;
  const people = new Map<string, any>();
  const target = { entityType: 'testing' as const, entityId: t.id };
  if (opts.seller && t.sellerId) people.set(t.sellerId, destination('/seller', { tab: 'testing', ...target }));
  people.set(t.agencyId, destination('/testing-portal', target));
  people.set(t.requesterId, destination('/buyer', { tab: 'testing', ...target }));
  people.delete(r.requesterId);
  for (const [userId, data] of people) {
    await notifications.notify({ userId, type: NotificationType.TESTING_UPDATE, title: `${title} ${t.requestNumber}`, body, data });
  }
}
