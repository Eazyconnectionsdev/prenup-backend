// src/mail/email-catalog.ts
// Every email the platform sends, built from its real template with sample
// data, for the admin email test page (Admin Settings → Email Tests). The
// templates are the same functions MailService sends with, so what is tested
// here is what customers receive.

import {
  buildCmNewCaseForReviewEmail,
  buildCmCaseReadyForYourReviewEmail,
  buildCmCaseAssignedToYouEmail,
  buildCmPreLawyerCompletedEmail,
  buildCmReturnedForCorrectionsEmail,
  buildCmApprovedConfirmationEmail,
  buildCmCeremonyApproachingEmail,
  buildCaseStillUnassignedEmail,
} from './templates/case-manager.templates';
import {
  buildPartnerInviteEmail,
  buildPartnerJoinedEmail,
  buildPartnerReminderEmail,
  buildHandshakeReviewRequestEmail,
  buildSubmissionPendingPartnerEmail,
  buildPartnerMakingChangesEmail,
  buildPartnerMadeChangesEmail,
  buildUpdatedFormsSubmittedEmail,
  buildMutualSubmitCompletedEmail,
} from './templates/partner-workflow.templates';
import {
  buildWelcomeVerificationEmail,
  buildPartnerWelcomeEmail,
  buildPaymentConfirmedEmail,
  buildPaymentFailedEmail,
  buildCoupleCaseManagerAssignedEmail,
  buildCaseReturnedForCorrectionsEmail,
  buildCoupleConfirmationRequestEmail,
  buildCaseApprovedByCaseManagerEmail,
  buildPreLawyerQuestionnaireCompletedEmail,
  buildLawyerSelectedByYouEmail,
  buildPartnerSelectedLawyerEmail,
  buildLawyerSelectedNotificationEmail,
  buildLawyerMessageEmail,
  buildBothLawyersSelectedEmail,
  buildLawyerAssignedByCaseManagerEmail,
  buildSolicitorSelectionReopenedEmail,
  buildPreLawyerQuestionnaireReopenedEmail,
  buildSolicitorChangedEmail,
  buildLawyerNoLongerInstructedEmail,
  buildInactivityReminderEmail,
  buildInactiveCasesReportEmail,
} from './templates/couple.templates';
import { buildLawyerWelcomeEmail, buildPasswordChangedEmail, buildPasswordResetEmail } from './templates/account.templates';

export interface BuiltEmail {
  subject: string;
  text?: string;
  html?: string;
}

export interface CatalogEmail {
  key: string;
  group: 'Account' | 'Partners' | 'Case manager review' | 'Lawyers' | 'Case managers' | 'Admins';
  name: string;
  /** Who receives it and when. */
  when: string;
  build: (ctx: { base: string; to: string }) => BuiltEmail;
}

const CASE_ID = 'CASE-2026-00001';
const P1 = 'Sophie';
const P2 = 'Liam';
const P1_FULL = 'Sophie Turner';
const P2_FULL = 'Liam Ward';
const CM = 'Shamsher Ahmed';
const LAWYER = 'Karen Weiner';
const FIRM = 'Hogwart Solicitors';
const NOTE = 'Please check the value of the house in section 2: it should be £450,000, not £45,000.';

const cmInfo = (base: string) => ({
  caseId: CASE_ID,
  partner1: P1_FULL,
  partner2: P2_FULL,
  caseUrl: `${base}/case-manager/cases`,
});

export const EMAIL_CATALOG: CatalogEmail[] = [
  // ── Account ────────────────────────────────────────────────────────────
  {
    key: 'welcome-verification',
    group: 'Account',
    name: 'Welcome and verification code',
    when: 'A new user signs up, or asks for the code again.',
    build: () => buildWelcomeVerificationEmail({ firstName: P1, otp: '482913', expiryText: 'This code expires in 10 minutes.' }),
  },
  {
    key: 'partner-welcome',
    group: 'Account',
    name: 'Partner welcome',
    when: 'Partner 2 registers from the invitation.',
    build: ({ base }) => buildPartnerWelcomeEmail({ firstName: P2, inviterName: P1, dashboardUrl: `${base}/dashboard` }),
  },
  {
    key: 'password-reset',
    group: 'Account',
    name: 'Password reset',
    when: 'Anyone asks to reset their password.',
    build: ({ base }) => buildPasswordResetEmail({ resetUrl: `${base}/reset-password?token=sample`, expiryHours: 1 }),
  },
  {
    key: 'password-changed',
    group: 'Account',
    name: 'Password changed',
    when: 'A password was changed.',
    build: ({ to }) => buildPasswordChangedEmail({ email: to }),
  },
  {
    key: 'payment-confirmed',
    group: 'Account',
    name: 'Payment confirmed',
    when: 'Partner 1 paid.',
    build: ({ base }) =>
      buildPaymentConfirmedEmail({
        firstName: P1,
        paymentId: 'pi_3SAMPLE0000000001',
        amount: '£499.00',
        paymentDate: '23 December 2026',
        serviceName: 'Prenuptial Agreement',
        dashboardUrl: `${base}/dashboard`,
      }),
  },
  {
    key: 'payment-failed',
    group: 'Account',
    name: 'Payment failed',
    when: 'A payment did not go through.',
    build: ({ base }) =>
      buildPaymentFailedEmail({
        firstName: P1,
        amount: '£499.00',
        reason: 'Your card was declined.',
        attemptedAt: '23 December 2026',
        dashboardUrl: `${base}/dashboard`,
      }),
  },

  // ── Partners ───────────────────────────────────────────────────────────
  {
    key: 'partner-invite',
    group: 'Partners',
    name: 'Invitation to Partner 2',
    when: 'Partner 1 invites their partner.',
    build: ({ base }) =>
      buildPartnerInviteEmail({
        inviterName: P1_FULL,
        partnerName: P2,
        inviteUrl: `${base}/register-partner?token=sample`,
        personalMessage: 'Looking forward to getting this sorted together!',
        targetWeddingDate: '14 June 2027',
      }),
  },
  {
    key: 'partner-joined',
    group: 'Partners',
    name: 'Partner joined',
    when: 'Partner 2 accepted the invitation (sent to Partner 1).',
    build: ({ base }) => buildPartnerJoinedEmail({ ownerName: P1, partnerName: P2_FULL, dashboardUrl: `${base}/dashboard` }),
  },
  {
    key: 'partner-reminder',
    group: 'Partners',
    name: 'Invitation reminder',
    when: 'Partner 2 has not accepted the invitation yet.',
    build: ({ base }) => buildPartnerReminderEmail({ inviterName: P1_FULL, partnerName: P2, continueUrl: `${base}/register-partner?token=sample` }),
  },
  {
    key: 'handshake-review',
    group: 'Partners',
    name: 'Please review your partner\'s information',
    when: 'Partner 1 sends their information to Partner 2 for review.',
    build: ({ base }) =>
      buildHandshakeReviewRequestEmail({
        recipientName: P2,
        submitterName: P1,
        caseId: CASE_ID,
        reviewUrl: `${base}/dashboard/final-review-confirmation`,
        notes: 'I have added the flat in Leeds, please check the figures.',
      }),
  },
  {
    key: 'submission-pending-partner',
    group: 'Partners',
    name: 'Your information is with your partner',
    when: 'The sender\'s copy when information is sent for review.',
    build: ({ base }) =>
      buildSubmissionPendingPartnerEmail({
        submitterName: P1,
        partnerName: P2,
        caseId: CASE_ID,
        caseUrl: `${base}/dashboard`,
        notes: 'I have added the flat in Leeds, please check the figures.',
      }),
  },
  {
    key: 'partner-making-changes',
    group: 'Partners',
    name: 'Your partner asked for changes',
    when: 'The reviewing partner chose "Make Changes".',
    build: ({ base }) =>
      buildPartnerMakingChangesEmail({ recipientName: P1, partnerName: P2, caseId: CASE_ID, dashboardUrl: `${base}/dashboard`, notes: NOTE }),
  },
  {
    key: 'partner-made-changes',
    group: 'Partners',
    name: 'Your partner made the changes',
    when: 'Corrected information was sent back for review.',
    build: ({ base }) =>
      buildPartnerMadeChangesEmail({
        recipientName: P2,
        partnerName: P1,
        caseId: CASE_ID,
        reviewUrl: `${base}/dashboard/final-review-confirmation`,
        notes: 'House value corrected to £450,000.',
      }),
  },
  {
    key: 'updated-forms-submitted',
    group: 'Partners',
    name: 'Your updated information was sent',
    when: 'The resubmitting partner\'s copy.',
    build: ({ base }) =>
      buildUpdatedFormsSubmittedEmail({
        submitterName: P1,
        partnerName: P2,
        caseId: CASE_ID,
        caseUrl: `${base}/dashboard`,
        notes: 'House value corrected to £450,000.',
      }),
  },
  {
    key: 'mutual-submit-completed',
    group: 'Partners',
    name: 'Both of you approved',
    when: 'Both partners approved the final review.',
    build: ({ base }) => buildMutualSubmitCompletedEmail({ userName: P1, partnerName: P2, caseId: CASE_ID, draftAgreementUrl: `${base}/dashboard` }),
  },
  {
    key: 'inactivity-reminder',
    group: 'Partners',
    name: 'Inactivity reminder',
    when: 'A partner has not done anything for a while.',
    build: ({ base }) =>
      buildInactivityReminderEmail({
        firstName: P1,
        caseId: CASE_ID,
        daysInactive: 7,
        nextStep: 'Complete your financial disclosure',
        continueUrl: `${base}/dashboard`,
      }),
  },

  // ── Case manager review (to the couple) ────────────────────────────────
  {
    key: 'couple-cm-assigned',
    group: 'Case manager review',
    name: 'Your case manager',
    when: 'A case manager was assigned (sent to each partner).',
    build: ({ base }) =>
      buildCoupleCaseManagerAssignedEmail({
        firstName: P1,
        caseId: CASE_ID,
        managerName: CM,
        managerEmail: 'casemanager@letsprenup.co.uk',
        managerPhone: '+44 20 7946 0000',
        dashboardUrl: `${base}/dashboard`,
      }),
  },
  {
    key: 'couple-confirmation-request',
    group: 'Case manager review',
    name: 'Please confirm your information',
    when: 'The case manager asks both partners to confirm.',
    build: ({ base }) =>
      buildCoupleConfirmationRequestEmail({
        firstName: P1,
        caseId: CASE_ID,
        managerName: CM,
        message: 'Please reply to this email to confirm everything is correct.',
        dashboardUrl: `${base}/dashboard`,
      }),
  },
  {
    key: 'case-returned',
    group: 'Case manager review',
    name: 'Changes needed',
    when: 'The case manager returned the case for corrections.',
    build: ({ base }) => buildCaseReturnedForCorrectionsEmail({ firstName: P1, caseId: CASE_ID, note: NOTE, dashboardUrl: `${base}/dashboard` }),
  },
  {
    key: 'case-approved',
    group: 'Case manager review',
    name: 'Case approved: next steps',
    when: 'The case manager approved the case.',
    build: ({ base }) =>
      buildCaseApprovedByCaseManagerEmail({ firstName: P1, caseId: CASE_ID, preLawyerUrl: `${base}/dashboard/lawyer-questionaries` }),
  },

  // ── Lawyers ────────────────────────────────────────────────────────────
  {
    key: 'pre-lawyer-completed',
    group: 'Lawyers',
    name: 'Pre-lawyer questionnaire completed',
    when: 'A partner submitted the pre-lawyer questionnaire.',
    build: ({ base }) =>
      buildPreLawyerQuestionnaireCompletedEmail({
        firstName: P1,
        caseId: CASE_ID,
        chosenLawyer: null,
        selectionUrl: `${base}/dashboard/lawyer-selection`,
        dashboardUrl: `${base}/dashboard`,
      }),
  },
  {
    key: 'lawyer-selected-by-you',
    group: 'Lawyers',
    name: 'You chose your solicitor',
    when: 'The partner who chose a lawyer.',
    build: ({ base }) =>
      buildLawyerSelectedByYouEmail({
        firstName: P1,
        caseId: CASE_ID,
        lawyerName: LAWYER,
        firmName: FIRM,
        contact: {
          name: 'Emma Clarke',
          jobTitle: 'Client Relations Manager',
          email: 'clients@hogwart-solicitors.co.uk',
          phone: '+44 20 7946 0123',
          preferredMethod: 'Email',
          availability: 'Monday to Friday, 9am to 5pm',
          instructions: 'Please quote your case ID when you get in touch.',
          fee: '£300 per hour + VAT (£360 incl. VAT)',
        },
        questionnaireDone: true,
        questionnaireUrl: `${base}/dashboard/lawyer-questionaries`,
        dashboardUrl: `${base}/dashboard`,
      }),
  },
  {
    key: 'partner-selected-lawyer',
    group: 'Lawyers',
    name: 'Your partner chose their solicitor',
    when: 'Sent to the other partner.',
    build: ({ base }) =>
      buildPartnerSelectedLawyerEmail({
        firstName: P2,
        partnerName: P1,
        caseId: CASE_ID,
        stillToChoose: true,
        selectionUrl: `${base}/dashboard/lawyer-selection`,
        dashboardUrl: `${base}/dashboard`,
      }),
  },
  {
    key: 'lawyer-selected-notification',
    group: 'Lawyers',
    name: 'New client (to the lawyer)',
    when: 'Sent to the lawyer a partner chose, with their message.',
    build: ({ base }) =>
      buildLawyerSelectedNotificationEmail({
        lawyerName: LAWYER,
        caseId: CASE_ID,
        caseUrl: `${base}/lawyer/assigned-cases`,
        notes: {
          clientName: P1_FULL,
          clientEmail: 'sophie@example.com',
          clientPhone: '+44 7700 900123',
          partnerName: P2_FULL,
          side: 'Partner 1',
          service: 'Prenuptial Agreement',
          weddingDate: '14 June 2027',
          stage: 'Lawyer Selection',
        },
        message: 'Hello, I would like you to advise me on our prenuptial agreement. Thank you, Sophie',
      }),
  },
  {
    key: 'lawyer-message',
    group: 'Lawyers',
    name: 'Message to the lawyer',
    when: 'A partner or case manager messages the lawyer.',
    build: ({ base }) =>
      buildLawyerMessageEmail({
        lawyerName: LAWYER,
        caseId: CASE_ID,
        caseUrl: `${base}/lawyer/assigned-cases`,
        senderName: P1_FULL,
        senderRole: 'your client',
        senderEmail: 'sophie@example.com',
        clientName: `${P1_FULL} (Partner 1)`,
        message: 'Could we arrange a call next week to go through the draft?',
      }),
  },
  {
    key: 'both-lawyers-selected',
    group: 'Lawyers',
    name: 'Both solicitors chosen',
    when: 'Both partners have chosen their lawyers.',
    build: ({ base }) => buildBothLawyersSelectedEmail({ firstName: P1, partnerName: P2, caseId: CASE_ID, lawyerName: LAWYER, dashboardUrl: `${base}/dashboard` }),
  },
  {
    key: 'lawyer-assigned-by-cm',
    group: 'Lawyers',
    name: 'Lawyer assigned by your case manager',
    when: 'A case manager assigned or changed a partner\'s lawyer.',
    build: ({ base }) =>
      buildLawyerAssignedByCaseManagerEmail({ firstName: P1, caseId: CASE_ID, lawyerName: LAWYER, priceText: '£300 per hour + VAT', dashboardUrl: `${base}/dashboard` }),
  },
  {
    key: 'solicitor-selection-reopened',
    group: 'Lawyers',
    name: 'Choose your solicitor again',
    when: 'A case manager or admin reset this partner\'s solicitor selection.',
    build: ({ base }) =>
      buildSolicitorSelectionReopenedEmail({
        firstName: P1,
        caseId: CASE_ID,
        previousLawyerName: LAWYER,
        reason: 'Sophie asked for a solicitor who can meet in person.',
        selectionUrl: `${base}/dashboard/lawyer-selection`,
      }),
  },
  {
    key: 'pre-lawyer-questionnaire-reopened',
    group: 'Lawyers',
    name: 'Pre-lawyer questionnaire reopened',
    when: 'A case manager or admin reopened this partner\'s questionnaire.',
    build: ({ base }) =>
      buildPreLawyerQuestionnaireReopenedEmail({
        firstName: P1,
        caseId: CASE_ID,
        reason: 'Please add the details of your pension, which were missing.',
        questionnaireUrl: `${base}/dashboard/lawyer-questionaries`,
      }),
  },
  {
    key: 'solicitor-changed',
    group: 'Lawyers',
    name: 'Your solicitor has been changed',
    when: 'A case manager or admin changed this partner\'s lawyer.',
    build: ({ base }) =>
      buildSolicitorChangedEmail({
        firstName: P1,
        caseId: CASE_ID,
        previousLawyerName: 'Rahul Singh',
        newLawyerName: LAWYER,
        firmName: FIRM,
        reason: 'Your previous solicitor is no longer available.',
        dashboardUrl: `${base}/dashboard`,
      }),
  },
  {
    key: 'lawyer-no-longer-instructed',
    group: 'Lawyers',
    name: 'No longer instructed (to the lawyer)',
    when: 'Sent to the previous solicitor (and their client contact) after a reset or change.',
    build: () =>
      buildLawyerNoLongerInstructedEmail({
        lawyerName: LAWYER,
        caseId: CASE_ID,
        clientName: `${P1_FULL} (Partner 1)`,
      }),
  },
  {
    key: 'lawyer-welcome',
    group: 'Lawyers',
    name: 'Lawyer account welcome',
    when: 'An admin creates a lawyer login.',
    build: ({ base, to }) =>
      buildLawyerWelcomeEmail({
        to,
        name: LAWYER,
        companyName: FIRM,
        loginUrl: `${base}/login`,
        setPasswordUrl: `${base}/reset-password?token=sample`,
        expiryHours: 72,
      }),
  },

  // ── Case managers ──────────────────────────────────────────────────────
  {
    key: 'cm-new-case',
    group: 'Case managers',
    name: 'New case for review',
    when: 'A case is ready for review and has no case manager.',
    build: ({ base }) => buildCmNewCaseForReviewEmail(cmInfo(base)),
  },
  {
    key: 'cm-ready-for-your-review',
    group: 'Case managers',
    name: 'Case ready for your review',
    when: 'A case assigned to this case manager is ready.',
    build: ({ base }) => buildCmCaseReadyForYourReviewEmail({ ...cmInfo(base), managerName: CM, resubmitted: false }),
  },
  {
    key: 'cm-assigned-to-you',
    group: 'Case managers',
    name: 'Case assigned to you',
    when: 'Someone assigned a case to this case manager.',
    build: ({ base }) =>
      buildCmCaseAssignedToYouEmail({ ...cmInfo(base), managerName: CM, assignedByName: 'Admin 1', stageLabel: 'Case Manager Review', inReview: true }),
  },
  {
    key: 'cm-pre-lawyer-completed',
    group: 'Case managers',
    name: 'Pre-lawyer stage completed',
    when: 'Both partners finished the questionnaire and chose lawyers.',
    build: ({ base }) => buildCmPreLawyerCompletedEmail({ ...cmInfo(base), managerName: CM, assigned: true }),
  },
  {
    key: 'cm-returned-copy',
    group: 'Case managers',
    name: 'Case returned (your copy)',
    when: 'The case manager\'s copy of a return for corrections.',
    build: ({ base }) => buildCmReturnedForCorrectionsEmail({ ...cmInfo(base), managerName: CM, p1Note: NOTE, p2Note: 'Please add your pension details.' }),
  },
  {
    key: 'cm-approved-copy',
    group: 'Case managers',
    name: 'Case approved (your copy)',
    when: 'The case manager\'s copy of an approval.',
    build: ({ base }) => buildCmApprovedConfirmationEmail({ ...cmInfo(base), managerName: CM, comments: 'All documents checked.' }),
  },
  {
    key: 'cm-ceremony-approaching',
    group: 'Case managers',
    name: 'Ceremony approaching',
    when: 'A paid case has its wedding date close.',
    build: ({ base }) => buildCmCeremonyApproachingEmail({ ...cmInfo(base), ceremonyDate: '14 January 2027', daysLeft: 22 }),
  },
  {
    key: 'cm-still-unassigned',
    group: 'Case managers',
    name: 'Case still unassigned',
    when: 'A paid case has had no case manager for a while.',
    build: ({ base }) => buildCaseStillUnassignedEmail({ ...cmInfo(base), hours: 48, paidAt: '21 December 2026' }),
  },

  // ── Admins ─────────────────────────────────────────────────────────────
  {
    key: 'inactive-cases-report',
    group: 'Admins',
    name: 'Inactive cases report',
    when: 'Sent to admins about cases with no activity.',
    build: ({ base }) =>
      buildInactiveCasesReportEmail({
        thresholdDays: 7,
        reportUrl: `${base}/admin/cases`,
        rows: [
          {
            caseId: CASE_ID,
            partners: `${P1_FULL} & ${P2_FULL}`,
            stage: 'Financial Disclosure',
            lastActivity: '14 December 2026',
            daysInactive: 9,
            remindersSent: 1,
            reminderLimitReached: false,
            url: `${base}/admin/cases`,
          },
        ],
      }),
  },
];

export function findCatalogEmail(key: string): CatalogEmail | undefined {
  return EMAIL_CATALOG.find((e) => e.key === key);
}
