import {
  Controller,
  Get,
  Param,
  Patch,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../common/jwt-auth.guard';
import { NotificationsService } from './notifications.service';

/**
 * The signed-in user's own notifications (the bell in the header).
 *
 *   GET   /notifications?limit=20&skip=0&unread=true   list, newest first
 *   GET   /notifications/unread-count                   { count }
 *   PATCH /notifications/read-all                       mark all read
 *   PATCH /notifications/:id/read                       mark one read
 */
@Controller('notifications')
@UseGuards(JwtAuthGuard)
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  private userId(req: any): string {
    const id = req.user?.id ?? req.user?._id;
    if (!id) throw new UnauthorizedException('Authentication required');
    return String(id);
  }

  @Get()
  list(
    @Req() req: any,
    @Query('limit') limit?: string,
    @Query('skip') skip?: string,
    @Query('unread') unread?: string,
  ) {
    return this.notifications.listForUser(this.userId(req), {
      limit: Number(limit) || undefined,
      skip: Number(skip) || undefined,
      unreadOnly: unread === 'true',
    });
  }

  @Get('unread-count')
  async unreadCount(@Req() req: any) {
    return { count: await this.notifications.unreadCount(this.userId(req)) };
  }

  // Declared before ':id/read' so "read-all" is never taken for an id.
  @Patch('read-all')
  markAllRead(@Req() req: any) {
    return this.notifications.markAllRead(this.userId(req));
  }

  @Patch(':id/read')
  markRead(@Req() req: any, @Param('id') id: string) {
    return this.notifications.markRead(this.userId(req), id);
  }
}
