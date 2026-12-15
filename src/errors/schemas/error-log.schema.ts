// Internal errors, frontend and backend, shown on Admin -> Internal Errors.
//
// One document per distinct error (see error-normalize.ts for what counts as
// the same error), with a running count and the most recent occurrences. A
// page stuck in a render loop therefore updates one record instead of writing
// thousands. Unlike the audit collections these are not append-only: an admin
// marks them resolved or ignored.

import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import { retentionSeconds } from '../../tracking/append-only.plugin';

// An error that has not happened for this long is removed (90 days default).
const ERROR_LOG_TTL = retentionSeconds('ERROR_LOG_RETENTION_DAYS', 90);

// Most recent occurrences kept on each error.
export const MAX_OCCURRENCES = 20;

export const ERROR_SOURCES = ['FRONTEND', 'BACKEND'] as const;
export type ErrorSource = (typeof ERROR_SOURCES)[number];

// FRONTEND: RUNTIME (uncaught script error), PROMISE (unhandled rejection),
//           RENDER (page crashed into an error screen), NETWORK (API could not
//           be reached / timed out), SERVER_RENDER (Next.js server).
// BACKEND:  REQUEST (API request answered 5xx), LOGGED (a service logged an
//           error, e.g. an email that failed to send), PROCESS (uncaught
//           exception / unhandled rejection in the API process).
export const FRONTEND_KINDS = ['RUNTIME', 'PROMISE', 'RENDER', 'NETWORK', 'SERVER_RENDER'] as const;
export const BACKEND_KINDS = ['REQUEST', 'LOGGED', 'PROCESS'] as const;
export const ERROR_KINDS = [...FRONTEND_KINDS, ...BACKEND_KINDS] as const;
export type FrontendErrorKind = (typeof FRONTEND_KINDS)[number];
export type ErrorKind = (typeof ERROR_KINDS)[number];

export const ERROR_STATUSES = ['OPEN', 'RESOLVED', 'IGNORED'] as const;
export type ErrorStatus = (typeof ERROR_STATUSES)[number];

@Schema({ _id: false })
export class ErrorOccurrence {
  @Prop({ type: Date, required: true })
  at!: Date;

  @Prop({ type: String, default: null })
  message?: string | null;

  @Prop({ type: Types.ObjectId, default: null })
  userId?: Types.ObjectId | null;

  @Prop({ type: String, default: null })
  userName?: string | null;

  @Prop({ type: String, default: null })
  email?: string | null;

  @Prop({ type: String, default: null })
  role?: string | null;

  @Prop({ type: String, default: null })
  ipAddress?: string | null;

  @Prop({ type: String, default: null })
  userAgent?: string | null;

  // Page (frontend) or API path (backend), without the query string.
  @Prop({ type: String, default: null })
  path?: string | null;

  @Prop({ type: Number, default: null })
  statusCode?: number | null;

  // Next.js error digest, to match a browser report with the server's.
  @Prop({ type: String, default: null })
  digest?: string | null;
}
const ErrorOccurrenceSchema = SchemaFactory.createForClass(ErrorOccurrence);

export type ErrorLogDocument = ErrorLog & Document;

@Schema({ timestamps: true, collection: 'error_logs' })
export class ErrorLog {
  @Prop({ type: String, required: true, unique: true })
  fingerprint!: string;

  @Prop({ type: String, enum: ERROR_SOURCES, required: true })
  source!: ErrorSource;

  @Prop({ type: String, enum: ERROR_KINDS, required: true })
  kind!: ErrorKind;

  // TypeError, MongoServerError, InternalServerErrorException ...
  @Prop({ type: String, default: null })
  name?: string | null;

  // Latest message.
  @Prop({ type: String, required: true })
  message!: string;

  // Where: logger context, API route or page route.
  @Prop({ type: String, default: null })
  module?: string | null;

  @Prop({ type: String, default: null })
  method?: string | null;

  // Normalised route, e.g. /api/cases/:id
  @Prop({ type: String, default: null })
  route?: string | null;

  @Prop({ type: Number, default: null })
  statusCode?: number | null;

  // Latest stack trace.
  @Prop({ type: String, default: null })
  stack?: string | null;

  // React component stack, for page crashes.
  @Prop({ type: String, default: null })
  componentStack?: string | null;

  @Prop({ type: Number, default: 0 })
  count!: number;

  @Prop({ type: Date, required: true })
  firstSeenAt!: Date;

  @Prop({ type: Date, required: true })
  lastSeenAt!: Date;

  @Prop({ type: [ErrorOccurrenceSchema], default: [] })
  occurrences!: ErrorOccurrence[];

  @Prop({ type: String, enum: ERROR_STATUSES, default: 'OPEN' })
  status!: ErrorStatus;

  @Prop({ type: Date, default: null })
  statusChangedAt?: Date | null;

  @Prop({ type: String, default: null })
  statusChangedBy?: string | null;

  // A resolved error that happened again.
  @Prop({ type: Date, default: null })
  reopenedAt?: Date | null;

  createdAt?: Date;
  updatedAt?: Date;
}

export const ErrorLogSchema = SchemaFactory.createForClass(ErrorLog);
ErrorLogSchema.index({ lastSeenAt: 1 }, { expireAfterSeconds: ERROR_LOG_TTL });
ErrorLogSchema.index({ status: 1, lastSeenAt: -1 });
ErrorLogSchema.index({ source: 1, lastSeenAt: -1 });
