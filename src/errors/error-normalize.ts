// How occurrences are grouped. Two errors are "the same" when they come from
// the same place with the same message once the parts that change on every
// occurrence (record ids, numbers, emails, tokens) are taken out. Without this
// "Case 64f... not found" would make a new entry for every case.

import { createHash } from 'crypto';

const OBJECT_ID = /\b[0-9a-f]{24}\b/gi;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const EMAIL = /[^\s@"'<>()]+@[^\s@"'<>()]+\.[a-z]{2,}/gi;
const NUMBER = /\b\d+(?:\.\d+)?\b/g;
const QUOTED = /(["'`])(?:(?!\1).){1,200}\1/g;

export function normalizeMessage(message: string): string {
  return String(message || '')
    .replace(UUID, '<uuid>')
    .replace(OBJECT_ID, '<id>')
    .replace(EMAIL, '<email>')
    .replace(QUOTED, '<value>')
    .replace(NUMBER, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 400);
}

/** "/api/cases/64f.../notes/3" -> "/api/cases/:id/notes/:n". Query strings are dropped. */
export function normalizePath(path: string | null | undefined): string | null {
  if (!path) return null;
  const clean = String(path).split(/[?#]/)[0];
  return (
    clean
      .split('/')
      .map((seg) => {
        if (!seg) return seg;
        if (/^[0-9a-f]{24}$/i.test(seg)) return ':id';
        if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) return ':uuid';
        if (/^\d+$/.test(seg)) return ':n';
        // Long opaque values (reset tokens, invite codes) in a path.
        if (seg.length >= 20 && /^[A-Za-z0-9_\-.]+$/.test(seg) && /\d/.test(seg)) return ':token';
        return seg;
      })
      .join('/')
      .slice(0, 300) || '/'
  );
}

/** Path with the query string and fragment removed, which can carry tokens. */
export function stripQuery(path: string | null | undefined): string | null {
  if (!path) return null;
  return String(path).split(/[?#]/)[0].slice(0, 500) || null;
}

/**
 * The first stack frame that is the app's own code, without line and column
 * numbers, so a rebuild does not split one bug into two entries.
 */
export function topFrame(stack: string | null | undefined): string {
  if (!stack) return '';
  const lines = String(stack).split('\n').map((l) => l.trim());
  const frames = lines.filter((l) => /^at\s/.test(l) || /@/.test(l));
  const own = frames.find((l) => !/node_modules|node:internal|\(native\)/.test(l)) ?? frames[0] ?? '';
  return own
    .replace(/:\d+(?::\d+)?\)?$/, '')
    .replace(/\?[^\s)]*/g, '')
    .slice(0, 300);
}

export function fingerprint(parts: (string | number | null | undefined)[]): string {
  return createHash('sha1')
    .update(parts.map((p) => (p === null || p === undefined ? '' : String(p))).join('|'))
    .digest('hex');
}

export const clip = (v: unknown, max: number): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v);
  if (!s) return null;
  return s.length > max ? `${s.slice(0, max)}…` : s;
};
