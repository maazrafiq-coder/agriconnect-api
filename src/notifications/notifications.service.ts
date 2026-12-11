import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { NotificationType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { MUTABLE_TYPES, isMutable } from './notification-prefs';

export interface NotifyInput {
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  // Free-form payload; `link` (a frontend path) lets the bell deep-link.
  data?: Record<string, any>;
}

// In-app notifications. The Notification table existed from the start but
// nothing ever wrote to it. Delivery here is deliberately best-effort: a
// failure to notify must never roll back or fail the business action that
// triggered it (e.g. placing a lien), so notify() swallows and logs errors.
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(private prisma: PrismaService) {}

  async notify(input: NotifyInput): Promise<void> {
    try {
      // Milestone 8: respect a mute, but only for types that may be muted.
      if (isMutable(input.type)) {
        const muted = await this.prisma.notificationPreference.findUnique({
          where: { userId_type: { userId: input.userId, type: input.type } },
        });
        if (muted?.muted) return;
      }
      await this.prisma.notification.create({
        data: {
          userId: input.userId,
          type: input.type,
          title: input.title,
          body: input.body,
          data: input.data as any,
        },
      });
    } catch (err: any) {
      this.logger.warn(`Could not create notification for ${input.userId}: ${err?.message}`);
    }
  }

  async notifyMany(inputs: NotifyInput[]): Promise<void> {
    await Promise.all(inputs.map((i) => this.notify(i)));
  }

  async list(userId: string, limit = 30) {
    return this.prisma.notification.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: Math.min(limit, 100),
    });
  }

  async unreadCount(userId: string) {
    const count = await this.prisma.notification.count({ where: { userId, isRead: false } });
    return { count };
  }

  async markRead(userId: string, id: string) {
    const n = await this.prisma.notification.findUnique({ where: { id } });
    // Same 404 for "not found" and "not yours" so ids can't be probed.
    if (!n || n.userId !== userId) throw new NotFoundException('Notification not found');
    if (n.isRead) return n;
    return this.prisma.notification.update({ where: { id }, data: { isRead: true, readAt: new Date() } });
  }

  async markAllRead(userId: string) {
    const r = await this.prisma.notification.updateMany({
      where: { userId, isRead: false },
      data: { isRead: true, readAt: new Date() },
    });
    return { updated: r.count };
  }

  // ── Milestone 8: notifications centre ────────────────────────────────────
  // Paged, filterable list for the full page. The bell keeps using list().
  async centre(userId: string, q: { unreadOnly?: boolean; type?: NotificationType; page?: number; limit?: number }) {
    const limit = Math.min(Math.max(q.limit || 20, 1), 100);
    const page = Math.max(q.page || 1, 1);
    const where: any = { userId, ...(q.unreadOnly && { isRead: false }), ...(q.type && { type: q.type }) };
    const [data, total, unread] = await Promise.all([
      this.prisma.notification.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit }),
      this.prisma.notification.count({ where }),
      this.prisma.notification.count({ where: { userId, isRead: false } }),
    ]);
    return { data, meta: { total, unread, page, limit, totalPages: Math.ceil(total / limit) } };
  }

  async markUnread(userId: string, id: string) {
    await this.own(userId, id);
    return this.prisma.notification.update({ where: { id }, data: { isRead: false, readAt: null } });
  }

  async remove(userId: string, id: string) {
    await this.own(userId, id);
    await this.prisma.notification.delete({ where: { id } });
    return { deleted: 1 };
  }

  /** Clears everything already read; unread ones are never removed this way. */
  async clearRead(userId: string) {
    const r = await this.prisma.notification.deleteMany({ where: { userId, isRead: true } });
    return { deleted: r.count };
  }

  private async own(userId: string, id: string) {
    const n = await this.prisma.notification.findUnique({ where: { id } });
    // Same 404 for "not found" and "not yours" so ids can't be probed.
    if (!n || n.userId !== userId) throw new NotFoundException('Notification not found');
    return n;
  }

  async preferences(userId: string) {
    const rows = await this.prisma.notificationPreference.findMany({ where: { userId, muted: true } });
    const muted = new Set(rows.map((r: any) => r.type));
    return {
      types: Object.values(NotificationType).map((type) => ({ type, canMute: isMutable(type), muted: isMutable(type) && muted.has(type) })),
    };
  }

  async setPreference(userId: string, type: NotificationType, muted: boolean) {
    if (!isMutable(type)) {
      throw new BadRequestException(`These notifications can't be turned off. You can mute: ${MUTABLE_TYPES.join(', ')}`);
    }
    await this.prisma.notificationPreference.upsert({
      where: { userId_type: { userId, type } },
      create: { userId, type, muted },
      update: { muted },
    });
    return this.preferences(userId);
  }
}
