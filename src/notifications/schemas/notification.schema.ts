import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import { NotificationType } from '../enum/notification-type.enum';

export type NotificationDocument = Notification & Document;

/**
 * One in-app notification for one user (the bell in the header).
 *
 * The title and message are written once, when the event happens, so the
 * list reads the same later even if names change. `readAt` is the only field
 * that changes afterwards.
 */
@Schema({ timestamps: true, collection: 'notifications' })
export class Notification {
  /** Who sees it. */
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  recipient!: Types.ObjectId;

  /** Who caused it (null for system notifications). */
  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  actor?: Types.ObjectId | null;

  /** The actor's name as it was when the notification was sent. */
  @Prop()
  actorName?: string;

  @Prop({ type: Types.ObjectId, ref: 'Case', required: true })
  caseId!: Types.ObjectId;

  @Prop({ type: String, enum: NotificationType, required: true })
  type!: NotificationType;

  @Prop({ required: true })
  title!: string;

  @Prop({ required: true })
  message!: string;

  /** The partner's own note, sent with the action (if any). */
  @Prop()
  note?: string;

  /** Where clicking it takes the user, a path on the site. */
  @Prop()
  link?: string;

  /** null until the recipient opens or marks it read. */
  @Prop({ type: Date, default: null })
  readAt?: Date | null;

  createdAt?: Date;
  updatedAt?: Date;
}

export const NotificationSchema = SchemaFactory.createForClass(Notification);

// The bell lists a user's newest first and counts their unread ones.
NotificationSchema.index({ recipient: 1, createdAt: -1 });
NotificationSchema.index({ recipient: 1, readAt: 1 });
