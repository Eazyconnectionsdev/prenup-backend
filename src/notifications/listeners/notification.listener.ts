import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { NotificationsService } from '../notifications.service';
import {
  NOTIFICATION_EVENT,
  NotificationEvent,
} from '../events/notification.event';

@Injectable()
export class NotificationListener {
  private readonly logger = new Logger(NotificationListener.name);

  constructor(private readonly notifications: NotificationsService) {}

  @OnEvent(NOTIFICATION_EVENT, { async: true })
  async handle(event: NotificationEvent) {
    try {
      await this.notifications.create(event);
    } catch (err) {
      // A missed notification must never break the action that caused it.
      this.logger.error(
        `Could not store ${event.type} notification for case ${event.caseId}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }
}
