// src/mail/templates/partner-workflow.templates.ts
// Email templates for partner onboarding and the partners' mutual review.
// Wording follows the testers' email sheet (December 2026).
// Brand: Let's Prenup

import { buildLetsPrenupEmailHtml } from './email-builder';
import {
  BRAND,
  BRAND_HTML,
  esc,
  nameCase,
  notesBox,
  notesText,
} from './template-utils';

export interface PartnerInviteEmailParams {
  inviterName: string;
  partnerName?: string;
  inviteUrl: string;
  personalMessage?: string;
  targetWeddingDate?: string;
  // The invited address already has an account: they sign in to accept.
  existingAccount?: boolean;
}

export interface PartnerJoinedEmailParams {
  ownerName: string;
  partnerName: string;
  dashboardUrl: string;
}

export interface PartnerReminderEmailParams {
  inviterName: string;
  partnerName: string;
  continueUrl: string;
}

export interface HandshakeReviewRequestEmailParams {
  recipientName: string;
  submitterName: string;
  caseId: string;
  reviewUrl: string;
  /** The submitter's note to their partner, if they wrote one. */
  notes?: string | null;
}

export interface SubmissionPendingPartnerEmailParams {
  submitterName: string;
  partnerName: string;
  caseId: string;
  caseUrl: string;
  notes?: string | null;
}

export interface PartnerMakingChangesEmailParams {
  /** The partner who sent the information for review. */
  recipientName: string;
  /** The partner who chose "Make Changes". */
  partnerName: string;
  caseId: string;
  dashboardUrl: string;
  notes?: string | null;
}

export interface PartnerMadeChangesEmailParams {
  recipientName: string;
  partnerName: string;
  caseId: string;
  reviewUrl: string;
  notes?: string | null;
}

export interface MutualSubmitCompletedEmailParams {
  userName: string;
  partnerName: string;
  caseId: string;
  draftAgreementUrl: string;
}

export interface CaseManagerAlertEmailParams {
  caseId: string;
  primaryApplicant: string;
  partnerApplicant: string;
  adminPortalUrl: string;
}

/** What the reviewing partner is asked to do (testers' sheet, item 9). */
const WHAT_YOU_NEED_TO_DO =
  'Carefully review the asset, income and debt disclosures. If adjustments are needed, you can request changes. Once approved by both of you, the information will be finalised and your draft agreement will be prepared.';

/**
 * EM-002 Partner Invitation Issued: sent to the invited partner (Partner 2).
 */
export function buildPartnerInviteEmail(params: PartnerInviteEmailParams) {
  const { inviteUrl, personalMessage, targetWeddingDate, existingAccount } = params;
  const inviterName = nameCase(params.inviterName) || 'Your partner';
  const partnerName = nameCase(params.partnerName);
  const hello = partnerName ? `Hello ${esc(partnerName)},<br/><br/>` : '';

  const weddingText = targetWeddingDate
    ? `Anticipated wedding date: <strong>${esc(targetWeddingDate)}</strong>.<br/><br/>`
    : '';
  const personalMsgText = personalMessage && personalMessage.trim()
    ? `<div style="background:#FFF1F2;border-left:4px solid #E28691;padding:12px 16px;margin:16px 0;font-style:italic;color:#881337;text-align:left;">
        &ldquo;${esc(personalMessage.trim()).replace(/\r?\n/g, '<br/>')}&rdquo;
       </div>`
    : '';

  const subject = `You've Been Invited to Join ${BRAND}`;
  const existingAccountText = existingAccount
    ? `You already have a ${BRAND_HTML} account with this email address, so there is nothing new to register. Sign in and accept the invitation to join them.<br/><br/>`
    : '';
  const text =
    `${partnerName ? `Hello ${partnerName},` : 'Hello,'}\n\n` +
    `${inviterName} has invited you to prepare your prenuptial agreement together on ${BRAND}.\n\n` +
    (personalMessage && personalMessage.trim() ? `Their message: "${personalMessage.trim()}"\n\n` : '') +
    (existingAccount
      ? `You already have an account with this email address. Sign in and accept the invitation here: ${inviteUrl}`
      : `Accept your invitation and get started here: ${inviteUrl}`) +
    `\n\nIf you were not expecting this invitation, you can safely ignore this email.\n\nTeam ${BRAND}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Partner Invitation',
    heading: `Join ${BRAND_HTML} Together`,
    icon: '💍',
    body: `${hello}<strong>${esc(inviterName)}</strong> has invited you to prepare your prenuptial agreement together on ${BRAND_HTML}.<br/><br/>
           ${existingAccountText}
           ${weddingText}
           ${personalMsgText}
           ${BRAND_HTML} provides a guided, secure and collaborative process for you both to share your details and agree on terms transparently.`,
    ctaLabel: existingAccount ? 'Sign In & Accept Invitation' : 'Accept Invitation & Start',
    ctaUrl: inviteUrl,
    footerNote: 'If you were not expecting this invitation, you can safely ignore this email.',
  });

  return { subject, text, html };
}

/**
 * Partner joined: sent to Partner 1 when the invited partner accepts
 * (testers' sheet, item 4).
 */
export function buildPartnerJoinedEmail(params: PartnerJoinedEmailParams) {
  const { dashboardUrl } = params;
  const ownerName = nameCase(params.ownerName) || 'there';
  const partnerName = nameCase(params.partnerName) || 'Your partner';

  const subject = `Your Partner Has Joined ${BRAND}`;
  const text =
    `Hello ${ownerName},\n\n` +
    `Your partner, ${partnerName}, has successfully accepted your invitation and created their account on ${BRAND}.\n\n` +
    `Your next step: complete your questionnaire. Fill out your respective sections. Once both of you complete the forms, you will be able to review each other's entries together before final submission.\n\n` +
    `Go to your dashboard: ${dashboardUrl}\n\nTeam ${BRAND}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Partner Joined',
    heading: `${esc(partnerName)} has joined your agreement!`,
    icon: '🎉',
    body: `Hello ${esc(ownerName)},<br/><br/>
           Your partner, <strong>${esc(partnerName)}</strong>, has successfully accepted your invitation and created their account on ${BRAND_HTML}.`,
    highlightBox: {
      title: 'Your next step: Complete your questionnaire',
      content: 'Fill out your respective sections. Once both of you complete the forms, you will be able to review each other&#39;s entries together before final submission.',
      type: 'info',
    },
    ctaLabel: 'Go To Your Dashboard',
    ctaUrl: dashboardUrl,
  });

  return { subject, text, html };
}

/**
 * Friendly reminder to the partner to complete their forms (not sent today).
 */
export function buildPartnerReminderEmail(params: PartnerReminderEmailParams) {
  const { continueUrl } = params;
  const inviterName = nameCase(params.inviterName) || 'Your partner';
  const partnerName = nameCase(params.partnerName) || 'there';

  const subject = `Reminder: Continue Your Questionnaire on ${BRAND}`;
  const text = `Hello ${partnerName},\n\nThis is a friendly reminder that ${inviterName} is waiting for you to complete your questionnaire on ${BRAND}.\n\nContinue here: ${continueUrl}\n\nTeam ${BRAND}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Gentle Reminder',
    heading: 'Your Questionnaire Is Waiting',
    icon: '⏳',
    body: `Hello ${esc(partnerName)},<br/><br/>
           Just a friendly reminder that <strong>${esc(inviterName)}</strong> is waiting for you to complete your questionnaire sections on ${BRAND_HTML}.<br/><br/>
           Completing your responses will allow both of you to review your joint information and move forward with creating your prenuptial agreement draft.`,
    ctaLabel: 'Continue Questionnaire',
    ctaUrl: continueUrl,
    footerNote: 'Need assistance? You can save your progress and return at any time.',
  });

  return { subject, text, html };
}

/**
 * EM-005 Information Submitted for Review, the reviewing partner's copy.
 * Partner 1 sent the information to Partner 2 for the first time
 * (testers' sheet, items 3 and 6).
 */
export function buildHandshakeReviewRequestEmail(params: HandshakeReviewRequestEmailParams) {
  const { caseId, reviewUrl, notes } = params;
  const recipientName = nameCase(params.recipientName) || 'there';
  const submitterName = nameCase(params.submitterName) || 'Your partner';

  const subject = `Action Required: Review and Approve Your Agreement – Case ${caseId}`;
  const text =
    `Hello ${recipientName},\n\n` +
    `${submitterName} has completed and submitted their questionnaire details for Case ${caseId}.\n\n` +
    `Review the information provided by both of you. If everything looks accurate, approve it to move your agreement to the next stage.` +
    notesText(`Notes from ${submitterName}`, notes) +
    `\n\nWhat you need to do: ${WHAT_YOU_NEED_TO_DO}\n\n` +
    `Review and approve your agreement: ${reviewUrl}\n\nTeam ${BRAND}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Action Required',
    heading: 'Your Agreement Is Ready for Review',
    icon: '🤝',
    body: `Hello ${esc(recipientName)},<br/><br/>
           <strong>${esc(submitterName)}</strong> has completed and submitted their questionnaire details for <strong>Case ${esc(caseId)}</strong>.<br/><br/>
           Review the information provided by both of you. If everything looks accurate, approve it to move your agreement to the next stage.`,
    detailsList: [
      { label: 'Case Number', value: esc(caseId) },
      { label: 'Submitted By', value: esc(submitterName) },
      { label: 'Current Status', value: 'Waiting for your review' },
    ],
    highlightBoxes: [
      notesBox(`Notes from ${submitterName}`, notes, 'warning'),
      { title: 'What you need to do', content: WHAT_YOU_NEED_TO_DO, type: 'info' },
    ],
    ctaLabel: 'Review & Approve Your Agreement',
    ctaUrl: reviewUrl,
  });

  return { subject, text, html };
}

/**
 * EM-005 Information Submitted for Review, the sender's copy
 * (testers' sheet, items 5 and 10).
 */
export function buildSubmissionPendingPartnerEmail(params: SubmissionPendingPartnerEmailParams) {
  const { caseId, caseUrl, notes } = params;
  const submitterName = nameCase(params.submitterName) || 'there';
  const partnerName = nameCase(params.partnerName) || 'your partner';

  const subject = `Your Agreement Is Ready for Your Partner's Review – Case ${caseId}`;
  const text =
    `Hello ${submitterName},\n\n` +
    `Thank you for completing your questionnaire for Case ${caseId}.\n\n` +
    `We have notified your partner, ${partnerName}, that your responses are ready for review. Once both of you have reviewed and confirmed your information, the mutual review process will be completed and your draft agreement will be prepared.\n\n` +
    `You can check the progress of your agreement at any time through your ${BRAND} dashboard.` +
    notesText(`Your notes to ${partnerName}`, notes) +
    `\n\nGo to your dashboard: ${caseUrl}\n\nTeam ${BRAND}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Submitted for Review',
    heading: 'Your Agreement Is Ready for Your Partner&#39;s Review',
    icon: '📬',
    body: `Hello ${esc(submitterName)},<br/><br/>
           Thank you for completing your questionnaire for <strong>Case ${esc(caseId)}</strong>.<br/><br/>
           We have notified your partner, <strong>${esc(partnerName)}</strong>, that your responses are ready for review. Once both of you have reviewed and confirmed your information, the mutual review process will be completed and your draft agreement will be prepared.<br/><br/>
           You can check the progress of your agreement at any time through your ${BRAND_HTML} dashboard.`,
    detailsList: [
      { label: 'Case Number', value: esc(caseId) },
      { label: 'Awaiting Review From', value: esc(partnerName) },
    ],
    highlightBox: notesBox(`Your notes to ${partnerName}`, notes, 'info'),
    ctaLabel: 'Go To Your Dashboard',
    ctaUrl: caseUrl,
  });

  return { subject, text, html };
}

/**
 * Corrections requested: the reviewing partner chose "Make Changes", which
 * hands the information to them to edit. The partner who sent it is told; the
 * changes themselves, with a note, follow in buildPartnerMadeChangesEmail.
 */
export function buildPartnerMakingChangesEmail(params: PartnerMakingChangesEmailParams) {
  const { caseId, dashboardUrl, notes } = params;
  const recipientName = nameCase(params.recipientName) || 'there';
  const partnerName = nameCase(params.partnerName) || 'Your partner';

  const subject = `Your Partner Is Making Changes – Case ${caseId}`;
  const text =
    `Hello ${recipientName},\n\n` +
    `${partnerName} has reviewed the information for Case ${caseId} and is making some changes before approving it.\n\n` +
    `There is nothing you need to do right now. We will email you when ${partnerName} sends the updated information back to you for review, with a note explaining what was changed.` +
    notesText(`Notes from ${partnerName}`, notes) +
    `\n\nGo to your dashboard: ${dashboardUrl}\n\nTeam ${BRAND}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Changes in Progress',
    heading: 'Your Partner Is Making Changes',
    icon: '📝',
    body: `Hello ${esc(recipientName)},<br/><br/>
           <strong>${esc(partnerName)}</strong> has reviewed the information for <strong>Case ${esc(caseId)}</strong> and is making some changes before approving it.<br/><br/>
           There is nothing you need to do right now. We will email you when ${esc(partnerName)} sends the updated information back to you for review, with a note explaining what was changed.`,
    highlightBox: notesBox(`Notes from ${partnerName}`, notes, 'warning'),
    ctaLabel: 'Go To Your Dashboard',
    ctaUrl: dashboardUrl,
  });

  return { subject, text, html };
}

/**
 * Corrected questionnaire resubmitted: the partner who made changes sent the
 * information back. Sent to the partner who now reviews it
 * (testers' sheet, items 7, 8 and 9).
 */
export function buildPartnerMadeChangesEmail(params: PartnerMadeChangesEmailParams) {
  const { caseId, reviewUrl, notes } = params;
  const recipientName = nameCase(params.recipientName) || 'there';
  const partnerName = nameCase(params.partnerName) || 'Your partner';

  const subject = `Your Partner Has Made Changes for Your Review – Case ${caseId}`;
  const text =
    `Hello ${recipientName},\n\n` +
    `${partnerName} has completed and submitted their questionnaire details for Case ${caseId}.\n\n` +
    `This is the Mutual Review stage. Please review both individual and joint responses carefully. If everything looks accurate, approve the forms to finalise the information and prepare your draft agreement.` +
    notesText('Changes Made by Your Partner', notes) +
    `\n\nWhat you need to do: ${WHAT_YOU_NEED_TO_DO}\n\n` +
    `Review the changes: ${reviewUrl}\n\n` +
    `Please review the changes made by your partner. Once you're happy with the updated information, you can approve it or make further changes.\n\nTeam ${BRAND}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Action Required',
    heading: 'Your Partner Has Made Changes for Your Review',
    icon: '📝',
    body: `Hello ${esc(recipientName)},<br/><br/>
           <strong>${esc(partnerName)}</strong> has completed and submitted their questionnaire details for <strong>Case ${esc(caseId)}</strong>.<br/><br/>
           This is the Mutual Review stage. Please review both individual and joint responses carefully. If everything looks accurate, approve the forms to finalise the information and prepare your draft agreement.`,
    detailsList: [
      { label: 'Case Number', value: esc(caseId) },
      { label: 'Changes Made By', value: esc(partnerName) },
      { label: 'Current Status', value: 'Waiting for your review' },
    ],
    highlightBoxes: [
      notesBox('Changes Made by Your Partner', notes, 'warning'),
      { title: 'What you need to do', content: WHAT_YOU_NEED_TO_DO, type: 'info' },
    ],
    ctaLabel: 'Review Changes',
    ctaUrl: reviewUrl,
    footerNote: 'Please review the changes made by your partner. Once you&#39;re happy with the updated information, you can approve it or make further changes.',
  });

  return { subject, text, html };
}

/**
 * Applicant resubmits forms after changes: the resubmitting partner's copy.
 */
export function buildUpdatedFormsSubmittedEmail(params: SubmissionPendingPartnerEmailParams) {
  const { caseId, caseUrl, notes } = params;
  const submitterName = nameCase(params.submitterName) || 'there';
  const partnerName = nameCase(params.partnerName) || 'your partner';

  const subject = `Your Updated Forms Have Been Submitted – Case ${caseId}`;
  const text =
    `Hello ${submitterName},\n\n` +
    `Thank you for updating your questionnaire for Case ${caseId}.\n\n` +
    `We have notified your partner, ${partnerName}, that your changes are ready for review. Once both of you have reviewed and confirmed your information, the mutual review process will be completed and your draft agreement will be prepared.\n\n` +
    `You can check the progress of your agreement at any time through your ${BRAND} dashboard.` +
    notesText(`Your notes to ${partnerName}`, notes) +
    `\n\nGo to your dashboard: ${caseUrl}\n\nTeam ${BRAND}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Submitted for Review',
    heading: 'Your Updated Forms Have Been Submitted',
    icon: '📬',
    body: `Hello ${esc(submitterName)},<br/><br/>
           Thank you for updating your questionnaire for <strong>Case ${esc(caseId)}</strong>.<br/><br/>
           We have notified your partner, <strong>${esc(partnerName)}</strong>, that your changes are ready for review. Once both of you have reviewed and confirmed your information, the mutual review process will be completed and your draft agreement will be prepared.<br/><br/>
           You can check the progress of your agreement at any time through your ${BRAND_HTML} dashboard.`,
    detailsList: [
      { label: 'Case Number', value: esc(caseId) },
      { label: 'Awaiting Review From', value: esc(partnerName) },
    ],
    highlightBox: notesBox(`Your notes to ${partnerName}`, notes, 'info'),
    ctaLabel: 'Go To Your Dashboard',
    ctaUrl: caseUrl,
  });

  return { subject, text, html };
}

/**
 * EM-006 Joint Information Approved & Locked: sent to both partners when the
 * second one approves (testers' sheet, items 11 and 12).
 */
export function buildMutualSubmitCompletedEmail(params: MutualSubmitCompletedEmailParams) {
  const { caseId, draftAgreementUrl } = params;
  const userName = nameCase(params.userName) || 'there';
  const partnerName = nameCase(params.partnerName) || 'your partner';

  const whatNext =
    'A dedicated Case Manager will review your case and check that your information is ready for the next stage. They will guide you through the process of selecting your independent lawyers and obtaining legal advice.';
  const subject = `You've Both Approved Your Information – Case ${caseId}`;
  const text =
    `Hello ${userName},\n\n` +
    `Both you and ${partnerName} have reviewed and approved your questionnaire information for Case ${caseId}.\n\n` +
    `Your information has now been finalised, and your initial draft prenuptial agreement has been prepared.\n\n` +
    `What happens next? ${whatNext}\n\n` +
    `Stage: Case Manager Review\n\n` +
    `View your draft agreement: ${draftAgreementUrl}\n\nThank you for choosing ${BRAND} for your prenuptial agreement.\n\nTeam ${BRAND}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Agreement Information Approved',
    heading: 'You&#39;ve Both Approved Your Information',
    icon: '✨',
    body: `Hello ${esc(userName)},<br/><br/>
           Both you and <strong>${esc(partnerName)}</strong> have reviewed and approved your questionnaire information for <strong>Case ${esc(caseId)}</strong>.<br/><br/>
           Your information has now been finalised, and your initial <strong>draft prenuptial agreement</strong> has been prepared.`,
    highlightBox: {
      title: 'What Happens Next?',
      content: whatNext,
      type: 'success',
    },
    detailsList: [
      { label: 'Case Number', value: esc(caseId) },
      { label: 'Partners', value: `${esc(userName)} &amp; ${esc(partnerName)}` },
      { label: 'Stage', value: 'Case Manager Review' },
    ],
    ctaLabel: 'View Your Draft Agreement',
    ctaUrl: draftAgreementUrl,
    footerNote: `Thank you for choosing ${BRAND_HTML} for your prenuptial agreement.`,
  });

  return { subject, text, html };
}

/**
 * Old case-manager alert (not sent; case-manager.templates.ts replaced it).
 */
export function buildCaseManagerAlertEmail(params: CaseManagerAlertEmailParams) {
  const { caseId, primaryApplicant, partnerApplicant, adminPortalUrl } = params;

  const subject = `New Case Ready for Assignment – Case ${caseId}`;
  const text = `Case ${caseId} has been mutually approved by ${primaryApplicant} and ${partnerApplicant} and is ready for Case Manager review.\n\nPortal: ${adminPortalUrl}\n\n${BRAND}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'New Case Awaiting Assignment',
    heading: `Case ${esc(caseId)} Ready for Review`,
    icon: '📋',
    body: `A couple has completed their mutual review and submitted their case.<br/><br/>
           Please assign a Case Manager to review the questionnaire responses and coordinate the next phase.`,
    detailsList: [
      { label: 'Case ID', value: esc(caseId) },
      { label: 'Primary Applicant', value: esc(primaryApplicant) },
      { label: 'Partner Applicant', value: esc(partnerApplicant) },
    ],
    ctaLabel: 'Review & Assign Case',
    ctaUrl: adminPortalUrl,
  });

  return { subject, text, html };
}
