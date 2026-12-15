// Sentry setup. Imported first in main.ts, before anything else loads, so the
// SDK can instrument modules as they are required. Does nothing unless
// SENTRY_DSN is set (in .env locally, and on the server).

import 'dotenv/config';
import * as Sentry from '@sentry/nestjs';
import { SENTRY_DATA_COLLECTION, scrubEvent, scrubSpan } from './errors/sentry';

const dsn = process.env.SENTRY_DSN?.trim();

if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'development',
    release: process.env.SENTRY_RELEASE || undefined,
    // Errors only. Performance tracing uses Sentry quota, so it is opt-in:
    // set SENTRY_TRACES_SAMPLE_RATE (e.g. 0.1) to turn it on.
    tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE) || 0,
    // The SDK's defaults collect far more than an API holding legal and
    // financial personal data should send: cookies, every header, request and
    // response bodies (passwords, case details), query strings (tokens),
    // database query data and local variable values. All off. The user is
    // identified only by the id and role we set ourselves.
    dataCollection: SENTRY_DATA_COLLECTION,
    // Second layer, in case an integration adds any of it anyway.
    beforeSend: (event) => scrubEvent(event),
    beforeSendSpan: (span) => scrubSpan(span),
    debug: process.env.SENTRY_DEBUG === 'true',
  });
}
