import { Body, Controller, Delete, Get, Patch, Param, Put, Query, UseGuards } from '@nestjs/common';
import { IsBoolean, IsEnum } from 'class-validator';
import { NotificationType } from '@prisma/client';
import { NotificationsService } from './notifications.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';

class SetPreferenceDto {
  @IsEnum(NotificationType) type: NotificationType;
  @IsBoolean() muted: boolean;
}

@Controller('notifications')
@UseGuards(JwtAuthGuard)
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  // GET /notifications — latest notifications for the logged-in user
  @Get()
  list(@CurrentUser('id') userId: string, @Query('limit') limit?: string) {
    return this.notifications.list(userId, limit ? Number(limit) || 30 : 30);
  }

  // GET /notifications/centre — paged + filtered list for the full page (M8)
  @Get('centre')
  centre(
    @CurrentUser('id') userId: string,
    @Query('unreadOnly') unreadOnly?: string, @Query('type') type?: string,
    @Query('page') page?: string, @Query('limit') limit?: string,
  ) {
    const t = type && (Object.values(NotificationType) as string[]).includes(type) ? (type as NotificationType) : undefined;
    return this.notifications.centre(userId, { unreadOnly: unreadOnly === 'true', type: t, page: Number(page) || 1, limit: Number(limit) || 20 });
  }

  // GET /notifications/preferences — which types can be muted, and which are (M8)
  @Get('preferences')
  preferences(@CurrentUser('id') userId: string) {
    return this.notifications.preferences(userId);
  }

  // PUT /notifications/preferences — mute or unmute one type (M8)
  @Put('preferences')
  setPreference(@CurrentUser('id') userId: string, @Body() dto: SetPreferenceDto) {
    return this.notifications.setPreference(userId, dto.type, dto.muted);
  }

  // DELETE /notifications/read — clear everything already read (literal before :id)
  @Delete('read')
  clearRead(@CurrentUser('id') userId: string) {
    return this.notifications.clearRead(userId);
  }

  // GET /notifications/unread-count — cheap poll for the bell badge
  @Get('unread-count')
  unreadCount(@CurrentUser('id') userId: string) {
    return this.notifications.unreadCount(userId);
  }

  // PATCH /notifications/read-all  (declared before :id/read — literal first)
  @Patch('read-all')
  markAllRead(@CurrentUser('id') userId: string) {
    return this.notifications.markAllRead(userId);
  }

  // PATCH /notifications/:id/read
  @Patch(':id/read')
  markRead(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.notifications.markRead(userId, id);
  }

  // PATCH /notifications/:id/unread (M8)
  @Patch(':id/unread')
  markUnread(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.notifications.markUnread(userId, id);
  }

  // DELETE /notifications/:id (M8)
  @Delete(':id')
  remove(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.notifications.remove(userId, id);
  }
}
