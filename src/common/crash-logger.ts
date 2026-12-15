// Why this exists: on the server the API is started by pm2, and when it goes
// down the useful part — the stack, and how much memory was in use at the time
// — was only ever on stdout. pm2 keeps that, but it is interleaved with every
// request log and is lost on `pm2 flush`. Worse, the failure mode that actually
// takes this process out is the kernel OOM killer (Chromium plus Node on a
// small box), and SIGKILL runs no handler at all, so nothing is written.
//
// So: every fatal event is appended to its own file, synchronously, and each
// clean shutdown leaves a marker. If a run starts and the previous run left no
// marker, the previous run was killed rather than stopped, and we say so. That
// one line is the difference between "the server crashed" and "the server was
// OOM-killed while rendering a PDF".

import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, readFileSync, writeFileSync, unlinkSync } from 'fs';
import { dirname, join } from 'path';
import { ErrorSink } from '../errors/error-sink';

const MAX_LOG_BYTES = 5 * 1024 * 1024;

/** Where the crash log lives. Absolute, so it does not follow the cwd. */
export const CRASH_LOG_PATH =
  process.env.CRASH_LOG_PATH || join(process.cwd(), 'logs', 'crash.log');

/** Written on a clean exit, checked on the next start. */
const SHUTDOWN_MARKER_PATH = join(dirname(CRASH_LOG_PATH), '.last-shutdown-clean');

let installed = false;

function memorySnapshot(): string {
  const m = process.memoryUsage();
  const mb = (n: number) => `${Math.round(n / 1024 / 1024)}MB`;
  return `rss=${mb(m.rss)} heapUsed=${mb(m.heapUsed)} heapTotal=${mb(m.heapTotal)} external=${mb(m.external)}`;
}

function rotateIfLarge(): void {
  try {
    if (existsSync(CRASH_LOG_PATH) && statSync(CRASH_LOG_PATH).size > MAX_LOG_BYTES) {
      renameSync(CRASH_LOG_PATH, `${CRASH_LOG_PATH}.1`);
    }
  } catch {
    // Rotation is a convenience; never let it stop the write below.
  }
}

/**
 * Append one entry to the crash log. Synchronous on purpose: an async write
 * scheduled during `uncaughtException` or a signal handler never runs, which
 * is precisely when the entry matters.
 */
export function writeCrashLog(kind: string, detail: string): void {
  const entry =
    [
      '',
      '='.repeat(78),
      `[${new Date().toISOString()}] ${kind}`,
      `pid=${process.pid} uptime=${process.uptime().toFixed(1)}s node=${process.version} ${memorySnapshot()}`,
      detail,
    ].join('\n') + '\n';

  try {
    mkdirSync(dirname(CRASH_LOG_PATH), { recursive: true });
    rotateIfLarge();
    appendFileSync(CRASH_LOG_PATH, entry);
  } catch (err) {
    // The log file is the fallback, so there is nothing below it but stderr.
    console.error(`[crash-logger] could not write ${CRASH_LOG_PATH}:`, (err as Error).message);
    console.error(entry);
  }
}

function describe(value: unknown): string {
  if (value instanceof Error) {
    const header = `${value.name}: ${value.message}`;
    const extra = (value as any).code ? ` (code ${(value as any).code})` : '';
    // V8 stacks already open with "Name: message", so printing the header
    // ourselves as well just repeats the line that matters most.
    const stack = value.stack ?? '';
    return stack.startsWith(header) ? `${header}${extra}${stack.slice(header.length)}` : `${header}${extra}\n${stack || '(no stack)'}`;
  }
  if (typeof value === 'object' && value !== null) {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function captureFatal(event: 'uncaughtException' | 'unhandledRejection', value: unknown): void {
  const err = value instanceof Error ? value : null;
  ErrorSink.capture({
    kind: 'PROCESS',
    module: event,
    name: err?.name ?? null,
    message: err
      ? `${err.message}${(err as any).code ? ` (code ${(err as any).code})` : ''}`
      : describe(value),
    stack: err?.stack ?? null,
  });
}

/**
 * Report on the previous run. Called once at startup, before anything else can
 * fail, so an OOM kill shows up in the log of the run that follows it.
 */
function reportPreviousRun(): void {
  let previousWasClean = false;
  let marker = '';
  try {
    if (existsSync(SHUTDOWN_MARKER_PATH)) {
      previousWasClean = true;
      marker = readFileSync(SHUTDOWN_MARKER_PATH, 'utf8').trim();
      unlinkSync(SHUTDOWN_MARKER_PATH);
    }
  } catch {
    // Treat an unreadable marker as absent.
  }

  if (previousWasClean) {
    // "Accounted for" rather than "clean": a bootstrap failure also lands
    // here, and it is not clean — but it did log its own reason above, so the
    // next start has nothing to add.
    writeCrashLog('startup', `previous run exited through a handler (${marker || 'no detail'})`);
    return;
  }

  // No marker: either this is the very first run on this host, or the previous
  // process never got to run its exit handler.
  const firstEverRun = !existsSync(CRASH_LOG_PATH);
  if (firstEverRun) {
    writeCrashLog('startup', 'first run on this host (no previous shutdown marker, no prior log)');
    return;
  }

  const warning =
    'PREVIOUS RUN DID NOT SHUT DOWN CLEANLY — no exit handler ran.\n' +
    'Nothing above this line belongs to that run\'s final moments, because\n' +
    'the process received no signal it could handle. The usual causes are:\n' +
    '  - the kernel OOM killer (SIGKILL): check `dmesg -T | grep -i -E "killed process|oom"`\n' +
    '  - `pm2 restart/reload` with a kill_timeout shorter than shutdown takes\n' +
    '  - the host itself rebooting\n' +
    'On this app the OOM case is the one to rule out first: each PDF render\n' +
    'holds a Chromium process alongside Node.';
  writeCrashLog('startup', warning);
  console.error(`[crash-logger] ${warning.split('\n')[0]} See ${CRASH_LOG_PATH}`);
}

/** Record that this run is ending on purpose, so the next start stays quiet. */
export function markCleanShutdown(reason: string): void {
  try {
    mkdirSync(dirname(SHUTDOWN_MARKER_PATH), { recursive: true });
    writeFileSync(SHUTDOWN_MARKER_PATH, `${new Date().toISOString()} ${reason}`);
  } catch {
    // Only costs a false "unclean shutdown" warning next time.
  }
}

export interface CrashLoggingOptions {
  /**
   * Called on SIGTERM/SIGINT so the app can close Chromium and drain
   * connections. It is given a deadline; after that the process exits anyway.
   */
  onShutdown?: (signal: string) => Promise<void> | void;
  /** Hard deadline for onShutdown, ms. Keep it under pm2's kill_timeout. */
  shutdownTimeoutMs?: number;
}

/**
 * Install the process-level handlers. Call this first thing in bootstrap.
 *
 * Note on `uncaughtException`: this keeps the process alive, which is
 * deliberate and predates this file — one stray async failure in a single
 * request used to take the whole API down and fail every other request with
 * it. Set EXIT_ON_UNCAUGHT=true to get Node's default behaviour back (exit,
 * and let pm2 restart) if a corrupt-state bug ever makes that the safer side.
 */
export function installCrashLogging(options: CrashLoggingOptions = {}): void {
  if (installed) return;
  installed = true;

  const { onShutdown, shutdownTimeoutMs = 8000 } = options;
  const exitOnUncaught = process.env.EXIT_ON_UNCAUGHT === 'true';

  reportPreviousRun();

  process.on('uncaughtException', (err, origin) => {
    writeCrashLog(`uncaughtException (${origin})`, describe(err));
    console.error(`[uncaughtException] (${origin}):`, err?.stack ?? err);
    // Also to Admin -> Internal Errors, once the app is up. Best effort: when
    // exiting below, the write may not finish, but the crash log above has it.
    captureFatal('uncaughtException', err);
    if (exitOnUncaught) {
      markCleanShutdown(`exiting on uncaughtException: ${err?.message ?? err}`);
      process.exit(1);
    }
  });

  process.on('unhandledRejection', (reason) => {
    writeCrashLog('unhandledRejection', describe(reason));
    console.error(
      '[unhandledRejection] a promise rejected with no handler:',
      reason instanceof Error ? reason.stack : reason,
    );
    captureFatal('unhandledRejection', reason);
  });

  let shuttingDown = false;
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      if (shuttingDown) return;
      shuttingDown = true;
      writeCrashLog(signal, 'shutting down on signal');
      console.log(`[${signal}] shutting down`);

      const finish = (how: string) => {
        markCleanShutdown(`${signal}: ${how}`);
        process.exit(0);
      };

      if (!onShutdown) return finish('no shutdown hook');

      const timer = setTimeout(() => {
        writeCrashLog(signal, `shutdown hook exceeded ${shutdownTimeoutMs}ms; exiting anyway`);
        finish('hook timed out');
      }, shutdownTimeoutMs);
      timer.unref?.();

      Promise.resolve()
        .then(() => onShutdown(signal))
        .then(
          () => {
            clearTimeout(timer);
            finish('hook completed');
          },
          (err) => {
            clearTimeout(timer);
            writeCrashLog(signal, `shutdown hook failed: ${describe(err)}`);
            finish('hook failed');
          },
        );
    });
  }
}
