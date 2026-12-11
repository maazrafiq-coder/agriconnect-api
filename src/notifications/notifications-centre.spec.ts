import { BadRequestException, NotFoundException } from '@nestjs/common';
import { NotificationsService } from './notifications.service';
import { MUTABLE_TYPES, isMutable } from './notification-prefs';

// Milestone 8 — notifications centre.
describe('NotificationsService centre (Milestone 8)', () => {
  let service: NotificationsService;
  let prisma: any;
  let prefs: Record<string, boolean>;

  beforeEach(() => {
    prefs = {};
    prisma = {
      notification: {
        create: jest.fn().mockResolvedValue({}),
        findMany: jest.fn().mockResolvedValue([{ id: 'n1' }]),
        count: jest.fn().mockResolvedValueOnce(45).mockResolvedValueOnce(7),
        findUnique: jest.fn(),
        update: jest.fn().mockImplementation(({ data }) => Promise.resolve(data)),
        delete: jest.fn().mockResolvedValue({}),
        deleteMany: jest.fn().mockResolvedValue({ count: 4 }),
      },
      notificationPreference: {
        findUnique: jest.fn().mockImplementation(({ where }) => {
          const k = `${where.userId_type.userId}:${where.userId_type.type}`;
          return Promise.resolve(k in prefs ? { muted: prefs[k] } : null);
        }),
        findMany: jest.fn().mockImplementation(() => Promise.resolve(Object.entries(prefs).filter(([, m]) => m).map(([k]) => ({ type: k.split(':')[1] })))),
        upsert: jest.fn().mockImplementation(({ where, create, update }) => { prefs[`${where.userId_type.userId}:${where.userId_type.type}`] = (update ?? create).muted; return Promise.resolve({}); }),
      },
    };
    service = new NotificationsService(prisma);
  });

  it('pages and filters only the caller\'s notifications, and reports unread overall', async () => {
    const out = await service.centre('u1', { unreadOnly: true, type: 'TESTING_UPDATE' as any, page: 2, limit: 20 });
    expect(prisma.notification.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId: 'u1', isRead: false, type: 'TESTING_UPDATE' }, skip: 20, take: 20,
    }));
    expect(out.meta).toEqual({ total: 45, unread: 7, page: 2, limit: 20, totalPages: 3 });
  });

  it('caps the page size and treats bad paging as page 1', async () => {
    await service.centre('u1', { page: -4, limit: 9999 });
    expect(prisma.notification.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 0, take: 100 }));
  });

  it('marks unread and deletes only the caller\'s own; someone else\'s is a 404', async () => {
    prisma.notification.findUnique.mockResolvedValue({ id: 'n1', userId: 'u1' });
    await service.markUnread('u1', 'n1');
    expect(prisma.notification.update).toHaveBeenCalledWith({ where: { id: 'n1' }, data: { isRead: false, readAt: null } });
    await expect(service.remove('u1', 'n1')).resolves.toEqual({ deleted: 1 });
    prisma.notification.findUnique.mockResolvedValue({ id: 'n2', userId: 'other' });
    await expect(service.remove('u1', 'n2')).rejects.toThrow(NotFoundException);
    await expect(service.markUnread('u1', 'n2')).rejects.toThrow(NotFoundException);
    expect(prisma.notification.delete).toHaveBeenCalledTimes(1);
  });

  it('clear-read deletes only the caller\'s already-read notifications', async () => {
    await expect(service.clearRead('u1')).resolves.toEqual({ deleted: 4 });
    expect(prisma.notification.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1', isRead: true } });
  });

  it('only offers the lower-stakes types for muting', () => {
    expect(MUTABLE_TYPES).toEqual(expect.arrayContaining(['OFFER_RECEIVED', 'TESTING_UPDATE', 'TRANSPORT_UPDATE', 'WAREHOUSE_UPDATE']));
    for (const t of ['KYC_UPDATE', 'PAYMENT_DUE', 'PAYMENT_RECEIVED', 'LOAN_UPDATE', 'ORDER_UPDATE', 'SYSTEM']) expect(isMutable(t as any)).toBe(false);
  });

  it('a muted type is not delivered; other types and other users still are', async () => {
    await service.setPreference('u1', 'TESTING_UPDATE' as any, true);
    await service.notify({ userId: 'u1', type: 'TESTING_UPDATE' as any, title: 't', body: 'b' });
    expect(prisma.notification.create).not.toHaveBeenCalled();
    await service.notify({ userId: 'u2', type: 'TESTING_UPDATE' as any, title: 't', body: 'b' });
    await service.notify({ userId: 'u1', type: 'TRANSPORT_UPDATE' as any, title: 't', body: 'b' });
    expect(prisma.notification.create).toHaveBeenCalledTimes(2);
  });

  it('unmuting delivers again', async () => {
    await service.setPreference('u1', 'TESTING_UPDATE' as any, true);
    await service.setPreference('u1', 'TESTING_UPDATE' as any, false);
    await service.notify({ userId: 'u1', type: 'TESTING_UPDATE' as any, title: 't', body: 'b' });
    expect(prisma.notification.create).toHaveBeenCalledTimes(1);
  });

  it('refuses to mute an essential type, even if a mute row somehow exists', async () => {
    await expect(service.setPreference('u1', 'PAYMENT_DUE' as any, true)).rejects.toThrow(BadRequestException);
    prefs['u1:KYC_UPDATE'] = true;
    await service.notify({ userId: 'u1', type: 'KYC_UPDATE' as any, title: 't', body: 'b' });
    expect(prisma.notification.create).toHaveBeenCalledTimes(1);
  });

  it('preferences lists every type with whether it can be muted and is muted', async () => {
    await service.setPreference('u1', 'OFFER_RECEIVED' as any, true);
    const { types } = await service.preferences('u1');
    expect(types.find((t: any) => t.type === 'OFFER_RECEIVED')).toEqual({ type: 'OFFER_RECEIVED', canMute: true, muted: true });
    expect(types.find((t: any) => t.type === 'SYSTEM')).toEqual({ type: 'SYSTEM', canMute: false, muted: false });
  });
});
