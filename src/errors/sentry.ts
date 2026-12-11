// Sentry for the API (project letsprenup-backend). Errors go to Sentry from
// the same places that record them for Admin -> Internal Errors:
//   5xx responses        security-exception.filter.ts -> captureRequestErrorInSentry
//   logger.error(...)    capturing-logger.ts          -> captureLoggedErrorInSentry
//   process crashes      Sentry's own uncaught exception / unhandled rejection
//                        handlers (they do not exit while crash-logger's
//                        handlers are installed)
//
// Privacy: this API carries legal and financial personal data, so events
// leave without request bodies, cookies, auth headers, query strings or IP
// addresses. The user is identified by id and role only.
//
// Everything here is a no-op when SENTRY_DSN is not set.

import * as Sentry from '@sentry/nestjs';
import { RequestContext } from '../common/request-context';
import { normalizePath, stripQuery } from './error-normalize';

const SENSITIVE_HEADERS = /^(cookie|set-cookie|authorization|proxy-authorization|x-forwarded-for|x-real-ip|stripe-signature)$/i;

/** What the SDK may collect on its own (see instrument.ts). */
type DataCollection = NonNullable<NonNullable<Parameters<typeof Sentry.init>[0]>['dataCollection']>;
export const SENTRY_DATA_COLLECTION: DataCollection = {
  userInfo: false,
  cookies: false,
  httpHeaders: { request: { allow: ['user-agent', 'content-type', 'accept'] }, response: false },
  httpBodies: [],
  urlQueryParams: false,
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
};

/** Remove personal and secret data from an event before it is sent. */
export function scrubEvent<T extends Sentry.Event>(event: T): T {
  const req = event.request;
  if (req) {
    delete req.data;
    delete req.cookies;
    delete req.query_string;
    if (typeof req.url === 'string') req.url = stripQuery(req.url) ?? undefined;
    if (req.headers) {
      for (const h of Object.keys(req.headers)) if (SENSITIVE_HEADERS.test(h)) delete req.headers[h];
    }
  }
  if (event.user) {
    event.user = event.user.id !== undefined ? { id: event.user.id } : {};
  }
  for (const b of event.breadcrumbs ?? []) {
    if (b.data && typeof b.data.url === 'string') b.data.url = stripQuery(b.data.url);
  }
  return event;
}

/**
 * Spans are sent only when tracing is turned on (SENTRY_TRACES_SAMPLE_RATE).
 * Keep query strings (reset and invite tokens) out of their names and URLs.
 */
type StreamedSpan = Parameters<NonNullable<NonNullable<Parameters<typeof Sentry.init>[0]>['beforeSendSpan']>>[0];
export function scrubSpan(span: StreamedSpan): StreamedSpan {
  const attrs = (span.attributes ?? {}) as Record<string, unknown>;
  for (const [key, value] of Object.entries(attrs)) {
    if (/query/i.test(key)) delete attrs[key];
    else if (typeof value === 'string' && /[?#]/.test(value)) attrs[key] = stripQuery(value) ?? '';
  }
  if (/[?#]/.test(span.name)) span.name = stripQuery(span.name) ?? span.name;
  return span;
}

export function sentryEnabled(): boolean {
  return !!Sentry.getClient();
}

function tagUser(scope: Sentry.Scope, user: { id?: unknown; _id?: unknown; role?: string } | null | undefined) {
  const id = user?.id ?? user?._id;
  if (id) scope.setUser({ id: String(id) });
  if (user?.role) scope.setTag('role', user.role);
}

/** An API request that ended in a 5xx. */
export function captureRequestErrorInSentry(exception: unknown, req: any, status: number) {
  if (!sentryEnabled()) return;
  const method = String(req?.method || '').toUpperCase();
  const pattern = typeof req?.route?.path === 'string' ? req.route.path : null;
  const route = normalizePath(pattern ?? stripQuery(req?.originalUrl || req?.url));
  Sentry.withScope((scope) => {
    scope.setTag('error.source', 'api-request');
    scope.setTag('http.status_code', String(status));
    if (route) scope.setTag('route', `${method} ${route}`);
    tagUser(scope, req?.user);
    Sentry.captureException(exception);
  });
}

/** An error a service logged and carried on from (logger.error). */
export function captureLoggedErrorInSentry(e: {
  module: string | null;
  message: string;
  name: string | null;
  stack: string | null;
  error: Error | null;
}) {
  if (!sentryEnabled()) return;
  Sentry.withScope((scope) => {
    scope.setLevel('error');
    scope.setTag('error.source', 'logged');
    if (e.module) scope.setTag('logger', e.module);
    const ctx = RequestContext.get();
    if (ctx?.path) scope.setTag('route', `${ctx.method ?? ''} ${normalizePath(ctx.path)}`.trim());
    tagUser(scope, ctx?.user);
    scope.setContext('log', { message: e.message, logger: e.module });

    if (e.error) {
      Sentry.captureException(e.error);
    } else if (e.stack) {
      // Only a stack string was logged: rebuild an error so Sentry can group
      // by where it happened.
      const err = new Error(e.message);
      err.name = e.name || 'LoggedError';
      err.stack = e.stack;
      Sentry.captureException(err);
    } else {
      Sentry.captureMessage(e.message, 'error');
    }
  });
}
