// src/mail/templates/template-utils.ts
// Small helpers shared by the email templates.

import type { EmailHighlightBox } from './email-builder';

/** The brand name as it appears in subjects and plain-text bodies. */
export const BRAND = "Let's Prenup";

/** The brand name inside HTML. */
export const BRAND_HTML = 'Let&#39;s Prenup';

export const SUPPORT_EMAIL = 'support@letsprenup.com';

/** Escape text a person typed (names, notes) before it goes into HTML. */
export const esc = (v: unknown) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** Escaped notes, keeping the writer's line breaks. */
export const notesHtml = (v: unknown) => esc(String(v ?? '').trim()).replace(/\r?\n/g, '<br/>');

/**
 * Names as people expect to see them: "deepika" -> "Deepika",
 * "rithik kumar" -> "Rithik Kumar". Only the first letter of each word is
 * raised, so "McDonald" stays as typed.
 */
export const nameCase = (v: unknown) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/(^|[\s\-'])(\p{Ll})/gu, (_m, sep: string, ch: string) => sep + ch.toUpperCase());

/** "1 December 2026" */
export const formatEmailDate = (d: Date | string | number | null | undefined) => {
  const date = d ? new Date(d) : new Date();
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Europe/London',
  });
};

/** The closing every customer email ends with. */
export const SIGN_OFF_TEXT = `If you have any questions or need assistance, please contact our support team at ${SUPPORT_EMAIL}.\n\nThank you for choosing ${BRAND}.\n\nBest regards,\nTeam ${BRAND}`;

export const SIGN_OFF_HTML = `If you have any questions or need assistance, please contact our support team at <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.<br/><br/>Thank you for choosing ${BRAND_HTML}.<br/>Best regards,<br/><strong>Team ${BRAND_HTML}</strong>`;

/** A highlight box for notes, or nothing when there are none. */
export const notesBox = (
  title: string,
  notes: string | null | undefined,
  type: EmailHighlightBox['type'] = 'warning',
): EmailHighlightBox | undefined => {
  const n = String(notes ?? '').trim();
  return n ? { title: esc(title), content: notesHtml(n), type } : undefined;
};

/** Plain-text block for notes, or an empty string. */
export const notesText = (title: string, notes: string | null | undefined) => {
  const n = String(notes ?? '').trim();
  return n ? `\n\n${title}:\n${n}` : '';
};
