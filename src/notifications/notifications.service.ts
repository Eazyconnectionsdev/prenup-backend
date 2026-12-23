import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  Notification,
  NotificationDocument,
} from './schemas/notification.schema';
import { NotificationEvent } from './events/notification.event';
import { NOTIFICATION_TEMPLATES } from './notification-templates';

const DEFAULT_PAGE = 20;
const MAX_PAGE = 50;

const toObjectId = (id: string, what: string) => {
  if (!Types.ObjectId.isValid(id)) {
    throw new BadRequestException(`Invalid ${what}`);
  }
  return new Types.ObjectId(id);
};

@Injectable()
export class NotificationsService {
  constructor(
    @InjectModel(Notification.name)
    private readonly notificationModel: Model<NotificationDocument>,
  ) {}

  /** Stores one notification, worded from its template. */
  async create(event: NotificationEvent): Promise<NotificationDocument> {
    const actorName = event.actorName?.trim() || 'Your partner';
    const { title, message, link } = NOTIFICATION_TEMPLATES[event.type](actorName);

    return this.notificationModel.create({
      recipient: toObjectId(event.recipientId, 'recipient'),
      actor: event.actorId ? toObjectId(event.actorId, 'actor') : null,
      actorName,
      caseId: toObjectId(event.caseId, 'case id'),
      type: event.type,
      title,
      message,
      note: event.note?.trim() || undefined,
      link,
    });
  }

  /** A user's notifications, newest first, one page at a time. */
  async listForUser(
    userId: string,
    opts: { limit?: number; skip?: number; unreadOnly?: boolean } = {},
  ) {
    const recipient = toObjectId(userId, 'user id');
    const limit = Math.min(Math.max(opts.limit ?? DEFAULT_PAGE, 1), MAX_PAGE);
    const skip = Math.max(opts.skip ?? 0, 0);
    const filter = opts.unreadOnly
      ? { recipient, readAt: null }
      : { recipient };

    const [items, total, unreadCount] = await Promise.all([
      this.notificationModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.notificationModel.countDocuments(filter),
      this.unreadCount(userId),
    ]);

    return { items, total, unreadCount, limit, skip };
  }

  async unreadCount(userId: string): Promise<number> {
    return this.notificationModel.countDocuments({
      recipient: toObjectId(userId, 'user id'),
      readAt: null,
    });
  }

  /** Marks one of the user's own notifications read. */
  async markRead(userId: string, notificationId: string) {
    const updated = await this.notificationModel
      .findOneAndUpdate(
        {
          _id: toObjectId(notificationId, 'notification id'),
          // Only ever the user's own: someone else's id is simply not found.
          recipient: toObjectId(userId, 'user id'),
        },
        [{ $set: { readAt: { $ifNull: ['$readAt', '$$NOW'] } } }],
        { new: true },
      )
      .lean()
      .exec();
    if (!updated) throw new NotFoundException('Notification not found');
    return updated;
  }

  /** Marks every unread notification of the user read. */
  async markAllRead(userId: string) {
    const { modifiedCount } = await this.notificationModel.updateMany(
      { recipient: toObjectId(userId, 'user id'), readAt: null },
      { $set: { readAt: new Date() } },
    );
    return { updated: modifiedCount };
  }
}
