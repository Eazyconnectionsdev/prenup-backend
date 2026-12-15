// The application logger. Prints exactly as Nest's default ConsoleLogger
// does, and also records every logger.error(...) as an internal error, so
// failures a service catches and carries on from (an email that did not send,
// a Stripe event that failed, the auto-archive job) reach Admin -> Internal
// Errors instead of only the server console.

import { ConsoleLogger } from '@nestjs/common';
import { ErrorSink } from './error-sink';
import { captureLoggedErrorInSentry } from './sentry';

// Contexts recorded elsewhere, or that would record twice:
//  ServerError       the exception filter records 5xx itself, with request detail
//  ExceptionsHandler Nest's own log of the same 5xx
//  ErrorLogService   a failure to record must not try to record itself
const SKIP_CONTEXTS = new Set(['ServerError', 'ExceptionsHandler', 'ErrorLogService']);

const looksLikeStack = (s: string) => /\n\s+at\s/.test(s) || /^\s*at\s/.test(s);

export class CapturingLogger extends ConsoleLogger {
  error(message: any, ...optionalParams: any[]) {
    super.error(message, ...optionalParams);
    try {
      this.capture(message, optionalParams);
    } catch {
      // Never let recording an error break the log line itself.
    }
  }

  private capture(message: any, params: any[]) {
    const rest = [...params];
    // Logger instances append their context as the last argument.
    let context: string | undefined = this.context;
    if (rest.length && typeof rest[rest.length - 1] === 'string' && !looksLikeStack(rest[rest.length - 1])) {
      context = rest.pop();
    }
    if (context && SKIP_CONTEXTS.has(context)) return;

    let text: string;
    let name: string | null = null;
    let stack: string | null = null;
    let original: Error | null = null;

    if (message instanceof Error) {
      text = message.message;
      name = message.name;
      stack = message.stack ?? null;
      original = message;
    } else if (typeof message === 'object' && message !== null) {
      try {
        text = JSON.stringify(message);
      } catch {
        text = String(message);
      }
    } else {
      text = String(message);
    }

    // Remaining arguments: a stack string, an Error, or extra detail.
    const extra: string[] = [];
    for (const p of rest) {
      if (p === undefined || p === null) continue;
      if (p instanceof Error) {
        name = name ?? p.name;
        stack = stack ?? p.stack ?? null;
        original = original ?? p;
        if (p.message && !text.includes(p.message)) extra.push(p.message);
      } else if (typeof p === 'string' && looksLikeStack(p)) {
        stack = stack ?? p;
      } else if (typeof p === 'string') {
        extra.push(p);
      } else if (typeof p === 'object') {
        const msg = (p as any).message;
        if (typeof msg === 'string' && msg && !text.includes(msg)) extra.push(msg);
        if (typeof (p as any).stack === 'string') stack = stack ?? (p as any).stack;
      }
    }

    const full = extra.length ? `${text}: ${extra.join('; ')}` : text;
    ErrorSink.capture({
      kind: 'LOGGED',
      module: context ?? null,
      name,
      message: full,
      stack,
    });
    captureLoggedErrorInSentry({ module: context ?? null, message: full, name, stack, error: original });
  }
}
