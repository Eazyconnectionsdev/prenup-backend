// src/mail/templates/case-manager.templates.ts
// Emails sent to case managers about a case.
//
// Who receives them (MailService.caseManagerRecipientsFor):
//   - no case manager assigned yet  -> every active case manager
//   - a case manager is assigned    -> that case manager only
// Brand: Let's Prenup

import { buildLetsPrenupEmailHtml } from './email-builder';

const escapeHtml = (v: string) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export interface CaseManagerCaseInfo {
  caseId: string;
  partner1: string;
  partner2: string;
  caseUrl: string;
}

const details = (info: CaseManagerCaseInfo, extra: Array<{ label: string; value: string }> = []) => [
  { label: 'Case ID', value: escapeHtml(info.caseId) },
  { label: 'Partner 1', value: escapeHtml(info.partner1) },
  { label: 'Partner 2', value: escapeHtml(info.partner2) },
  ...extra.map((e) => ({ label: e.label, value: escapeHtml(e.value) })),
];

/**
 * CM-1: the case entered Case Manager Review and nobody owns it yet.
 * Sent to every active case manager.
 */
export function buildCmNewCaseForReviewEmail(info: CaseManagerCaseInfo) {
  const subject = `New Case in Case Manager Review – Case ${info.caseId}`;
  const text =
    `Case ${info.caseId} (${info.partner1} & ${info.partner2}) has entered Case Manager Review.\n\n` +
    `Both partners have approved their final review. The case has no case manager yet: open it and assign it.\n` +
    `Once it is assigned, further emails about this case go to the assigned case manager only.\n\n` +
    `Open the case: ${info.caseUrl}\n\nLet's Prenup`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'New Case – Not Assigned',
    heading: `Case ${escapeHtml(info.caseId)} Needs a Case Manager`,
    icon: '📋',
    body:
      `Both partners have approved their final review and this case has entered <strong>Case Manager Review</strong>.<br/><br/>` +
      `It has no case manager yet. Please open the case and assign it.`,
    detailsList: details(info, [{ label: 'Stage', value: 'Case Manager Review' }]),
    ctaLabel: 'Open Case',
    ctaUrl: info.caseUrl,
    footerNote:
      'Every case manager received this email. Once the case is assigned, only the assigned case manager will receive further emails about it.',
  });
  return { subject, text, html };
}

/**
 * CM-2: the case entered (or came back to) Case Manager Review and already
 * has a case manager. Sent to the assigned case manager only.
 */
export function buildCmCaseReadyForYourReviewEmail(
  info: CaseManagerCaseInfo & { managerName: string; resubmitted: boolean },
) {
  const subject = info.resubmitted
    ? `Case ${info.caseId} Resubmitted for Your Review`
    : `Case ${info.caseId} Is Ready for Your Review`;
  const lead = info.resubmitted
    ? `The couple have made their changes and approved their final review again, so case ${info.caseId} is back with you in Case Manager Review.`
    : `Both partners have approved their final review and case ${info.caseId}, which is assigned to you, has entered Case Manager Review.`;
  const text = `Hello ${info.managerName},\n\n${lead}\n\nOpen the case: ${info.caseUrl}\n\nLet's Prenup`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: info.resubmitted ? 'Case Resubmitted' : 'Ready for Review',
    heading: info.resubmitted ? 'A Case Is Back With You' : 'A Case Is Ready for Your Review',
    icon: '📋',
    body: `Hello ${escapeHtml(info.managerName)},<br/><br/>${escapeHtml(lead)}<br/><br/>Please review the submission and approve it or return it to draft.`,
    detailsList: details(info, [{ label: 'Stage', value: 'Case Manager Review' }]),
    ctaLabel: 'Review Case',
    ctaUrl: info.caseUrl,
  });
  return { subject, text, html };
}

/**
 * CM-3: a case was assigned to this case manager by someone else (an admin
 * or another case manager). Sent to the newly assigned case manager only.
 */
export function buildCmCaseAssignedToYouEmail(
  info: CaseManagerCaseInfo & {
    managerName: string;
    assignedByName: string;
    stageLabel: string;
    inReview: boolean;
  },
) {
  const subject = `Case ${info.caseId} Has Been Assigned to You`;
  const next = info.inReview
    ? 'The case is in Case Manager Review now and is waiting for you.'
    : `The case is at the "${info.stageLabel}" stage. You will receive an email when it needs you.`;
  const text =
    `Hello ${info.managerName},\n\n${info.assignedByName} has assigned case ${info.caseId} (${info.partner1} & ${info.partner2}) to you.\n` +
    `${next}\n\nFrom now on, emails about this case come to you only.\n\nOpen the case: ${info.caseUrl}\n\nLet's Prenup`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Case Assigned',
    heading: 'A Case Has Been Assigned to You',
    icon: '👤',
    body:
      `Hello ${escapeHtml(info.managerName)},<br/><br/>` +
      `<strong>${escapeHtml(info.assignedByName)}</strong> has assigned this case to you.<br/><br/>${escapeHtml(next)}`,
    detailsList: details(info, [{ label: 'Current stage', value: info.stageLabel }]),
    ctaLabel: 'Open Case',
    ctaUrl: info.caseUrl,
    footerNote: 'From now on, emails about this case are sent to you only.',
  });
  return { subject, text, html };
}

/**
 * CM-4: both partners have submitted the pre-lawyer questionnaire and chosen
 * a solicitor. Sent to the assigned case manager (or, if none, every case
 * manager, with a request to assign one).
 */
export function buildCmPreLawyerCompletedEmail(
  info: CaseManagerCaseInfo & { managerName?: string; assigned: boolean },
) {
  const subject = `Pre-Lawyer Stage Completed – Case ${info.caseId}`;
  const lead =
    'Both partners have submitted their pre-lawyer questionnaire and each has chosen a solicitor. The case is ready for the lawyer stage.';
  const unassigned = info.assigned ? '' : ' This case has no case manager yet: please open it and assign one.';
  const greeting = info.managerName ? `Hello ${info.managerName},\n\n` : '';
  const text = `${greeting}${lead}${unassigned}\n\nOpen the case: ${info.caseUrl}\n\nLet's Prenup`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Pre-Lawyer Stage Complete',
    heading: 'Ready for the Lawyer Stage',
    icon: '⚖️',
    body:
      `${info.managerName ? `Hello ${escapeHtml(info.managerName)},<br/><br/>` : ''}${escapeHtml(lead)}` +
      `${unassigned ? `<br/><br/><strong>${escapeHtml(unassigned.trim())}</strong>` : ''}`,
    detailsList: details(info, [{ label: 'Stage', value: 'Pre-Lawyer Completed' }]),
    ctaLabel: 'Open Case',
    ctaUrl: info.caseUrl,
  });
  return { subject, text, html };
}

const noteText = (label: string, note?: string | null) => {
  const n = String(note ?? '').trim();
  return n ? `\n\n${label}:\n${n}` : '';
};
const noteBox = (title: string, note?: string | null) => {
  const n = String(note ?? '').trim();
  return n
    ? { title: escapeHtml(title), content: escapeHtml(n).replace(/\r?\n/g, '<br/>'), type: 'warning' as const }
    : undefined;
};

/**
 * CM-5: the case manager returned the case to the couple for corrections.
 * Their own copy, with the note each partner was sent.
 */
export function buildCmReturnedForCorrectionsEmail(
  info: CaseManagerCaseInfo & { managerName: string; p1Note?: string | null; p2Note?: string | null },
) {
  const subject = `Case ${info.caseId} Returned to the Couple for Corrections`;
  const lead = `Case ${info.caseId} (${info.partner1} & ${info.partner2}) has been returned to the couple for corrections. Each partner was emailed the note written for them.`;
  const after = 'When both partners have made their corrections and approved the final review again, the case comes back to you and you will receive an email.';
  const text =
    `Hello ${info.managerName},\n\n${lead}` +
    noteText(`Note for ${info.partner1}`, info.p1Note) +
    noteText(`Note for ${info.partner2}`, info.p2Note) +
    `\n\n${after}\n\nOpen the case: ${info.caseUrl}\n\nLet's Prenup`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Corrections Requested',
    heading: 'Case Returned for Corrections',
    icon: '✏️',
    body: `Hello ${escapeHtml(info.managerName)},<br/><br/>${escapeHtml(lead)}<br/><br/>${escapeHtml(after)}`,
    detailsList: details(info, [{ label: 'Stage', value: 'Draft (corrections)' }]),
    highlightBoxes: [
      noteBox(`Note for ${info.partner1}`, info.p1Note),
      noteBox(`Note for ${info.partner2}`, info.p2Note),
    ],
    ctaLabel: 'Open Case',
    ctaUrl: info.caseUrl,
  });
  return { subject, text, html };
}

/**
 * CM-6: the case manager approved the case. Their own copy.
 */
export function buildCmApprovedConfirmationEmail(
  info: CaseManagerCaseInfo & { managerName: string; comments?: string | null },
) {
  const subject = `Case ${info.caseId} Approved – Pre-Lawyer Stage Open`;
  const lead = `Case ${info.caseId} (${info.partner1} & ${info.partner2}) has passed Case Manager review. Both partners have been asked to complete their pre-lawyer questionnaire and then select their independent lawyers.`;
  const after = 'You will receive an email when both partners have done so.';
  const text =
    `Hello ${info.managerName},\n\n${lead}\n\n${after}` +
    noteText('Your comments', info.comments) +
    `\n\nOpen the case: ${info.caseUrl}\n\nLet's Prenup`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Case Approved',
    heading: 'Case Manager Review Complete',
    icon: '✅',
    body: `Hello ${escapeHtml(info.managerName)},<br/><br/>${escapeHtml(lead)}<br/><br/>${escapeHtml(after)}`,
    detailsList: details(info, [{ label: 'Stage', value: 'Pre-Lawyer Questionnaire' }]),
    highlightBox: noteBox('Your comments', info.comments),
    ctaLabel: 'Open Case',
    ctaUrl: info.caseUrl,
  });
  return { subject, text, html };
}

/**
 * CM-7: the couple paid although their ceremony is close (they acknowledged
 * the 29-35 day warning, or it has got closer since). The case was marked
 * High priority. Sent like CM-1/CM-2: the assigned case manager, or every
 * active case manager when there is none.
 */
export function buildCmCeremonyApproachingEmail(
  info: CaseManagerCaseInfo & { ceremonyDate: string; daysLeft: number | null },
) {
  const when =
    info.daysLeft === null
      ? info.ceremonyDate
      : info.daysLeft < 0
        ? `${info.ceremonyDate} (already passed)`
        : `${info.ceremonyDate} (${info.daysLeft} day${info.daysLeft === 1 ? '' : 's'} away)`;
  const subject = `High Priority: Ceremony Approaching – Case ${info.caseId}`;
  const text =
    `Case ${info.caseId} (${info.partner1} & ${info.partner2}) has been paid for, and the couple's ceremony is close: ${when}.\n\n` +
    `At checkout they acknowledged that completion before the ceremony cannot be guaranteed. ` +
    `The case has been marked High priority.\n\n` +
    `Open the case: ${info.caseUrl}\n\nLet's Prenup`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'High Priority',
    heading: `Ceremony Approaching – Case ${escapeHtml(info.caseId)}`,
    icon: '⏰',
    body:
      `This case has been paid for and the couple's ceremony is close.<br/><br/>` +
      `At checkout they acknowledged that completion before the ceremony cannot be guaranteed. ` +
      `The case has been marked <strong>High priority</strong>.`,
    detailsList: details(info, [
      { label: 'Ceremony date', value: when },
      { label: 'Priority', value: 'High' },
    ]),
    ctaLabel: 'Open Case',
    ctaUrl: info.caseUrl,
  });
  return { subject, text, html };
}

/**
 * CM-8: a paid case still has no case manager after `hours` hours. Sent once
 * per case to every active case manager and admin.
 */
export function buildCaseStillUnassignedEmail(
  info: CaseManagerCaseInfo & { hours: number; paidAt: string },
) {
  const subject = `No Case Manager Yet – Case ${info.caseId}`;
  const text =
    `Case ${info.caseId} (${info.partner1} & ${info.partner2}) was paid for on ${info.paidAt} ` +
    `and still has no case manager after ${info.hours} hours.\n\n` +
    `Please open the case and assign a case manager.\n\n` +
    `Open the case: ${info.caseUrl}\n\nLet's Prenup`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Action Needed',
    heading: `Case ${escapeHtml(info.caseId)} Has No Case Manager`,
    icon: '⚠️',
    body:
      `This case was paid for and still has no case manager after <strong>${info.hours} hours</strong>.<br/><br/>` +
      `Please open the case and assign a case manager.`,
    detailsList: details(info, [{ label: 'Paid', value: info.paidAt }]),
    ctaLabel: 'Open Case',
    ctaUrl: info.caseUrl,
    footerNote: 'Every case manager and admin received this email. It is sent once per case.',
  });
  return { subject, text, html };
}
