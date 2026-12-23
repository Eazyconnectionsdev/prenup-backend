import { NotificationType } from '../enum/notification-type.enum';

export const NOTIFICATION_EVENT = 'notification.create';

/**
 * Emitted by the feature that something happened in (cases, ...). The
 * notifications listener turns it into a stored notification, so a failure
 * there can never fail the action itself.
 */
export class NotificationEvent {
  type!: NotificationType;
  recipientId!: string;
  caseId!: string;
  actorId?: string | null;
  actorName?: string;
  /** The note the actor sent with the action, shown under the message. */
  note?: string | null;
}
