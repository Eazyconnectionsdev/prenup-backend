// A hand-off point for errors raised where Nest's dependency injection cannot
// reach: the process-level handlers in crash-logger (installed before the app
// exists) and the application logger (created before any module). The
// ErrorLogService plugs itself in once it is ready; until then, and if it is
// never ready (no database), captured errors are simply not stored. They are
// still printed and, for fatal ones, written to the crash log as before.

export type SinkError = {
  kind: 'LOGGED' | 'PROCESS';
  // Logger context (e.g. "MailService") or the process event name.
  module: string | null;
  message: string;
  name?: string | null;
  stack?: string | null;
};

type Sink = (e: SinkError) => void;

let sink: Sink | null = null;

export const ErrorSink = {
  set(fn: Sink | null) {
    sink = fn;
  },
  capture(e: SinkError) {
    if (!sink) return;
    try {
      sink(e);
    } catch {
      // Capturing an error must never raise another one.
    }
  },
};
