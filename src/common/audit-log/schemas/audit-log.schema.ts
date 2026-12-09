import {
  Prop,
  Schema,
  SchemaFactory,
} from '@nestjs/mongoose';

import {
  Document,
  Types,
} from 'mongoose';
import { AuditAction } from '../enum/audit-action.enum';
import { appendOnlyPlugin } from '../../../tracking/append-only.plugin';


export type AuditLogDocument = AuditLog & Document;

@Schema({
  timestamps: true,
  collection: 'audit_logs',
})
export class AuditLog {
  @Prop({
    required: true,
  })
  module!: string;

  @Prop({
    required: true,
  })
  entityType!: string;

  @Prop({
    type: Types.ObjectId,
    required: true,
  })
  entityId!: Types.ObjectId;

  @Prop({
    type: Types.ObjectId,
    required: true,
    index: true,
  })
  caseId!: Types.ObjectId;

  @Prop({
    type: String,
    enum: AuditAction,
    required: true,
  })
  action!: AuditAction;

  @Prop()
  stage?: string;

  @Prop({
    type: Object,
  })
  changedFields?: Record<string, { old: any; new: any }>;

  @Prop()
  notes?: string;

  // null when nobody acted on a user's behalf (scheduled work, webhooks):
  // shown as "System".
  @Prop({
    type: Types.ObjectId,
    ref: 'User',
    default: null,
  })
  userId?: Types.ObjectId | null;

  @Prop()
  userRole?: string;

  @Prop()
  ipAddress?: string;

  @Prop()
  userAgent?: string;
}

export const AuditLogSchema = SchemaFactory.createForClass(AuditLog);

// A case's audit trail is part of its legal record: entries are written once
// and can never be edited or deleted through the application.
AuditLogSchema.plugin(appendOnlyPlugin);

AuditLogSchema.index({ caseId: 1, createdAt: -1 });
AuditLogSchema.index({ module: 1, entityType: 1, entityId: 1, createdAt: -1 });
AuditLogSchema.index({ userId: 1, createdAt: -1 });