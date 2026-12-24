// src/mail/templates/couple.templates.ts
// Emails to the couple (and to their chosen lawyer) outside the partners'
// mutual review: sign-up, payment, case manager decisions, the pre-lawyer
// stage and inactivity reminders. Wording follows the testers' email sheet
// (December 2026). Email IDs (EM-xxx) are the sheet's catalogue numbers.
// Brand: Let's Prenup

import { buildLetsPrenupEmailHtml } from './email-builder';
import {
  BRAND,
  BRAND_HTML,
  SIGN_OFF_HTML,
  SIGN_OFF_TEXT,
  esc,
  nameCase,
  notesBox,
  notesText,
} from './template-utils';

const hello = (name?: string | null) => {
  const n = nameCase(name);
  return n ? `Hello ${n},` : 'Hello,';
};
const helloHtml = (name?: string | null) => esc(hello(name));

// ---------------------------------------------------------------------------
// EM-001 Account Registration Confirmation (welcome + email verification)
// ---------------------------------------------------------------------------
export function buildWelcomeVerificationEmail(p: { firstName?: string | null; otp: string; expiryText: string }) {
  const subject = `Verify Your Email Address – ${BRAND}`;
  const text =
    `${hello(p.firstName)}\n\n` +
    `Welcome to ${BRAND}! Thank you for creating your account.\n\n` +
    `To confirm your email address, enter this verification code: ${p.otp}\n\n` +
    `${p.expiryText}\n\n` +
    `Never share this code with anyone. If you did not create a ${BRAND} account, you can safely ignore this email.\n\nTeam ${BRAND}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: `Welcome to ${BRAND_HTML}`,
    heading: 'Verify Your Email Address',
    icon: '✉️',
    body: `${helloHtml(p.firstName)}<br/><br/>
           Welcome to ${BRAND_HTML}! Thank you for creating your account. To get started, please confirm your email address with the verification code below.
           <div style="margin:22px auto 6px;display:inline-block;padding:14px 28px;border:1px dashed #E28691;border-radius:10px;background:#FFF1F2;font-size:30px;font-weight:800;letter-spacing:8px;color:#0F172A;">${esc(p.otp)}</div><br/>
           <span style="font-size:13px;color:#64748B;">${esc(p.expiryText)}</span>`,
    footerNote: `Never share this code with anyone. If you did not create a ${BRAND_HTML} account, you can safely ignore this email.`,
  });
  return { subject, text, html };
}

// ---------------------------------------------------------------------------
// EM-003 Partner Registration Confirmation (Partner 2's welcome)
// ---------------------------------------------------------------------------
export function buildPartnerWelcomeEmail(p: { firstName?: string | null; inviterName?: string | null; dashboardUrl: string }) {
  const inviter = nameCase(p.inviterName) || 'your partner';
  const subject = `Welcome to ${BRAND} – Your Account Is Ready`;
  const text =
    `${hello(p.firstName)}\n\n` +
    `Welcome to ${BRAND}! Your account has been created and you have joined ${inviter}'s prenuptial agreement.\n\n` +
    `Your email address is verified, so you can sign in at any time with the password you chose.\n\n` +
    `Your next step: complete your questionnaire. Fill out your sections; once both of you have completed the forms, you will review each other's entries together.\n\n` +
    `Go to your dashboard: ${p.dashboardUrl}\n\n${SIGN_OFF_TEXT}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Welcome',
    heading: `Welcome to ${BRAND_HTML}`,
    icon: '🎉',
    body: `${helloHtml(p.firstName)}<br/><br/>
           Your account has been created and you have joined <strong>${esc(inviter)}</strong>&#39;s prenuptial agreement on ${BRAND_HTML}.<br/><br/>
           Your email address is verified, so you can sign in at any time with the password you chose.`,
    highlightBox: {
      title: 'Your next step: Complete your questionnaire',
      content: 'Fill out your respective sections. Once both of you complete the forms, you will be able to review each other&#39;s entries together before final submission.',
      type: 'info',
    },
    ctaLabel: 'Go To Your Dashboard',
    ctaUrl: p.dashboardUrl,
    footerNote: SIGN_OFF_HTML,
  });
  return { subject, text, html };
}

// ---------------------------------------------------------------------------
// EM-004 Payment Confirmation & Invoice (testers' sheet, item 2)
// ---------------------------------------------------------------------------
export interface PaymentConfirmedParams {
  firstName?: string | null;
  paymentId: string;
  amount: string; // already formatted, e.g. "£499.00"
  paymentDate: string; // e.g. "1 December 2026"
  serviceName?: string | null;
  dashboardUrl: string;
}

export function buildPaymentConfirmedEmail(p: PaymentConfirmedParams) {
  const first = nameCase(p.firstName);
  const subject = `Payment Confirmed – Your ${BRAND} Agreement`;
  const whatsNext = `You can now invite your partner and begin completing the steps towards your prenuptial agreement through your ${BRAND} dashboard.`;
  const text =
    `Payment Successful\n\n` +
    `${first ? `Hi ${first},` : 'Hi,'}\n\n` +
    `Thank you for choosing ${BRAND}. Your payment has been received successfully, and your prenuptial agreement journey can now begin.\n\n` +
    `Payment ID: ${p.paymentId}\n` +
    (p.serviceName ? `Service: ${p.serviceName}\n` : '') +
    `Amount Paid: ${p.amount}\n` +
    `Payment Date: ${p.paymentDate}\n` +
    `Payment Status: Successful\n\n` +
    `What's Next?\n${whatsNext}\n\n` +
    `Go to your dashboard: ${p.dashboardUrl}\n\n${SIGN_OFF_TEXT}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Payment Confirmed',
    heading: 'Payment Successful',
    icon: '✅',
    body: `${first ? `Hi ${esc(first)},` : 'Hi,'}<br/><br/>
           Thank you for choosing ${BRAND_HTML}. Your payment has been received successfully, and your prenuptial agreement journey can now begin.`,
    detailsList: [
      { label: 'Payment ID', value: esc(p.paymentId) },
      ...(p.serviceName ? [{ label: 'Service', value: esc(p.serviceName) }] : []),
      { label: 'Amount Paid', value: esc(p.amount) },
      { label: 'Payment Date', value: esc(p.paymentDate) },
      { label: 'Payment Status', value: '<span style="color:#15803D;">Successful</span>' },
    ],
    highlightBox: { title: 'What&#39;s Next?', content: esc(whatsNext), type: 'success' },
    ctaLabel: 'Go To Your Dashboard',
    ctaUrl: p.dashboardUrl,
    footerNote: SIGN_OFF_HTML,
  });
  return { subject, text, html };
}

// ---------------------------------------------------------------------------
// Payment failed: payment action required
// ---------------------------------------------------------------------------
export function buildPaymentFailedEmail(p: {
  firstName?: string | null;
  amount?: string | null;
  reason?: string | null;
  attemptedAt: string;
  dashboardUrl: string;
}) {
  const first = nameCase(p.firstName);
  const subject = `Action Required: Your ${BRAND} Payment Was Not Completed`;
  const text =
    `${first ? `Hi ${first},` : 'Hi,'}\n\n` +
    `We were unable to take your payment for your ${BRAND} agreement, so no money was taken for this attempt.\n\n` +
    (p.amount ? `Amount: ${p.amount}\n` : '') +
    `Date: ${p.attemptedAt}\n` +
    (p.reason ? `Reason given by the card issuer: ${p.reason}\n` : '') +
    `\nPlease try again from your dashboard, with the same card or a different one.\n\n` +
    `Go to your dashboard: ${p.dashboardUrl}\n\n${SIGN_OFF_TEXT}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Payment Action Required',
    heading: 'Your Payment Was Not Completed',
    icon: '⚠️',
    body: `${first ? `Hi ${esc(first)},` : 'Hi,'}<br/><br/>
           We were unable to take your payment for your ${BRAND_HTML} agreement, so no money was taken for this attempt.<br/><br/>
           Please try again from your dashboard, with the same card or a different one.`,
    detailsList: [
      ...(p.amount ? [{ label: 'Amount', value: esc(p.amount) }] : []),
      { label: 'Date', value: esc(p.attemptedAt) },
      { label: 'Payment Status', value: '<span style="color:#B91C1C;">Not completed</span>' },
    ],
    highlightBox: p.reason
      ? { title: 'Reason given by the card issuer', content: esc(p.reason), type: 'alert' }
      : undefined,
    ctaLabel: 'Go To Your Dashboard',
    ctaUrl: p.dashboardUrl,
    footerNote: SIGN_OFF_HTML,
  });
  return { subject, text, html };
}

// ---------------------------------------------------------------------------
// EM-008 Case Coordinator Assigned (to the couple)
// ---------------------------------------------------------------------------
export function buildCoupleCaseManagerAssignedEmail(p: {
  firstName?: string | null;
  caseId: string;
  managerName: string;
  managerEmail?: string | null;
  managerPhone?: string | null;
  dashboardUrl: string;
}) {
  const manager = nameCase(p.managerName) || 'Your Case Manager';
  const subject = `Your Case Manager Has Been Assigned – Case ${p.caseId}`;
  const text =
    `${hello(p.firstName)}\n\n` +
    `A Case Manager has been assigned to Case ${p.caseId}.\n\n` +
    `Name: ${manager}\n` +
    (p.managerEmail ? `Email: ${p.managerEmail}\n` : '') +
    (p.managerPhone ? `Phone: ${p.managerPhone}\n` : '') +
    `\nYour Case Manager will review your case and guide you through the next steps.\n\n` +
    `Go to your dashboard: ${p.dashboardUrl}\n\n${SIGN_OFF_TEXT}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Case Update',
    heading: 'Your Case Manager Has Been Assigned',
    icon: '👤',
    body: `${helloHtml(p.firstName)}<br/><br/>
           A Case Manager has been assigned to <strong>Case ${esc(p.caseId)}</strong>. They will review your case and guide you through the next steps.`,
    detailsList: [
      { label: 'Case Manager', value: esc(manager) },
      ...(p.managerEmail ? [{ label: 'Email', value: esc(p.managerEmail) }] : []),
      ...(p.managerPhone ? [{ label: 'Phone', value: esc(p.managerPhone) }] : []),
    ],
    ctaLabel: 'Go To Your Dashboard',
    ctaUrl: p.dashboardUrl,
    footerNote: SIGN_OFF_HTML,
  });
  return { subject, text, html };
}

// ---------------------------------------------------------------------------
// Case manager asks both partners to confirm their information (to each
// partner). A reply goes to the case manager, who files each partner's
// confirmation on the case before approving it.
// ---------------------------------------------------------------------------
export function buildCoupleConfirmationRequestEmail(p: {
  firstName?: string | null;
  caseId: string;
  managerName?: string | null;
  message?: string | null;
  dashboardUrl: string;
}) {
  const named = nameCase(p.managerName);
  const who = named ? `${named}, your Case Manager,` : 'Your Case Manager';
  const message = String(p.message ?? '').trim();
  const subject = `Action Required: Please Confirm Your Information – Case ${p.caseId}`;
  const ask =
    'Please check the information you have given, then reply to this email to confirm that it is complete and correct, ' +
    'or to tell your Case Manager what needs to change. Your Case Manager needs a confirmation from each of you before your case can move on to the lawyers.';
  const text =
    `${hello(p.firstName)}\n\n` +
    `${who} has reviewed Case ${p.caseId} and asks you and your partner to confirm your information.` +
    notesText('Message from your Case Manager', message) +
    `\n\n${ask}\n\nReview your information: ${p.dashboardUrl}\n\n${SIGN_OFF_TEXT}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Confirmation Required',
    heading: 'Please Confirm Your Information',
    icon: '✅',
    body: `${helloHtml(p.firstName)}<br/><br/>
           ${esc(who)} has reviewed <strong>Case ${esc(p.caseId)}</strong> and asks you and your partner to confirm your information.`,
    highlightBox: notesBox('Message from your Case Manager', message, 'info'),
    highlightBoxes: [{ title: 'What you need to do', content: esc(ask), type: 'info' }],
    ctaLabel: 'Review Your Information',
    ctaUrl: p.dashboardUrl,
    footerNote: 'Reply to this email to send your confirmation straight to your Case Manager.',
  });
  return { subject, text, html };
}

// ---------------------------------------------------------------------------
// Case manager returned the case for corrections (to each partner)
// ---------------------------------------------------------------------------
export function buildCaseReturnedForCorrectionsEmail(p: {
  firstName?: string | null;
  caseId: string;
  note?: string | null;
  dashboardUrl: string;
}) {
  const own = String(p.note ?? '').trim();
  const subject = `Action Required: Corrections Needed – Case ${p.caseId}`;
  const ask = own
    ? 'Please sign in, make the corrections described above, and then approve the final review again. Once you have both approved it, your case will go back to your Case Manager.'
    : 'There is nothing specific for you to change. Once your partner has made their corrections, please check your information and approve the final review again.';
  const text =
    `${hello(p.firstName)}\n\n` +
    `Your Case Manager has reviewed Case ${p.caseId} and returned it to you so that some corrections can be made.` +
    notesText('Notes from your Case Manager', own) +
    `\n\n${ask}\n\nGo to your dashboard: ${p.dashboardUrl}\n\n${SIGN_OFF_TEXT}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Corrections Required',
    heading: 'Your Case Manager Has Requested Corrections',
    icon: '✏️',
    body: `${helloHtml(p.firstName)}<br/><br/>
           Your Case Manager has reviewed <strong>Case ${esc(p.caseId)}</strong> and returned it to you so that some corrections can be made.`,
    highlightBox: notesBox('Notes from your Case Manager', own, 'warning'),
    highlightBoxes: [{ title: 'What you need to do', content: esc(ask), type: 'info' }],
    ctaLabel: 'Go To Your Dashboard',
    ctaUrl: p.dashboardUrl,
    footerNote: 'Please action this as soon as possible to avoid delays.',
  });
  return { subject, text, html };
}

// ---------------------------------------------------------------------------
// EM-009 Administrative Review Completed: the case manager approved the case
// ---------------------------------------------------------------------------
const INDEPENDENCE_NOTE =
  'Each of you must choose your own independent lawyer: you cannot both choose the same one. This ensures that both of you receive independent legal advice.';

export function buildCaseApprovedByCaseManagerEmail(p: {
  firstName?: string | null;
  caseId: string;
  comments?: string | null;
  preLawyerUrl: string;
}) {
  const subject = `Your Case Has Passed Case Manager Review – Case ${p.caseId}`;
  const text =
    `${hello(p.firstName)}\n\n` +
    `Good news: your Case Manager has reviewed Case ${p.caseId}, and it has passed Case Manager review.\n\n` +
    `Your next steps:\n1. Complete your pre-lawyer questionnaire.\n2. Then select your independent lawyer for legal advice.\n\n${INDEPENDENCE_NOTE}` +
    notesText('Notes from your Case Manager', p.comments) +
    `\n\nComplete your pre-lawyer questionnaire: ${p.preLawyerUrl}\n\n${SIGN_OFF_TEXT}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Case Manager Review Complete',
    heading: 'Your Case Has Passed Case Manager Review',
    icon: '✅',
    body: `${helloHtml(p.firstName)}<br/><br/>
           Good news: your Case Manager has reviewed <strong>Case ${esc(p.caseId)}</strong>, and it has passed Case Manager review.<br/><br/>
           Please complete your pre-lawyer questionnaire. Once it is done, you can select your independent lawyer for legal advice.`,
    highlightBox: {
      title: 'Your next steps',
      content: `1. Complete your pre-lawyer questionnaire.<br/>2. Select your independent lawyer.<br/><br/>${esc(INDEPENDENCE_NOTE)}`,
      type: 'success',
    },
    highlightBoxes: [notesBox('Notes from your Case Manager', p.comments, 'info')],
    detailsList: [
      { label: 'Case Number', value: esc(p.caseId) },
      { label: 'Stage', value: 'Pre-Lawyer Questionnaire' },
    ],
    ctaLabel: 'Complete Pre-Lawyer Questionnaire',
    ctaUrl: p.preLawyerUrl,
    footerNote: SIGN_OFF_HTML,
  });
  return { subject, text, html };
}

// ---------------------------------------------------------------------------
// EM-011 / EM-012 Partner 1 / Partner 2 (pre-lawyer) Questionnaire Completed
// Sent to the partner who submitted it: please select your lawyer.
// ---------------------------------------------------------------------------
export function buildPreLawyerQuestionnaireCompletedEmail(p: {
  firstName?: string | null;
  caseId: string;
  /** The lawyer this partner already chose, if any. */
  chosenLawyer?: string | null;
  selectionUrl: string;
  dashboardUrl: string;
}) {
  const chosen = String(p.chosenLawyer ?? '').trim();
  const subject = chosen
    ? `Pre-Lawyer Questionnaire Completed – Case ${p.caseId}`
    : `Pre-Lawyer Questionnaire Completed: Please Select Your Lawyer – Case ${p.caseId}`;
  const next = chosen
    ? `You have already selected ${chosen} as your independent lawyer, so your part of this stage is complete. We will let you know when your partner has finished theirs.`
    : `Your next step is to select your independent lawyer. ${INDEPENDENCE_NOTE}`;
  const text =
    `${hello(p.firstName)}\n\n` +
    `Thank you for completing your pre-lawyer questionnaire for Case ${p.caseId}.\n\n${next}\n\n` +
    (chosen ? `Go to your dashboard: ${p.dashboardUrl}` : `Select your lawyer: ${p.selectionUrl}`) +
    `\n\n${SIGN_OFF_TEXT}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Pre-Lawyer Questionnaire Completed',
    heading: chosen ? 'Your Pre-Lawyer Questionnaire Is Complete' : 'Please Select Your Lawyer',
    icon: '⚖️',
    body: `${helloHtml(p.firstName)}<br/><br/>
           Thank you for completing your pre-lawyer questionnaire for <strong>Case ${esc(p.caseId)}</strong>.`,
    highlightBox: { title: chosen ? 'Your lawyer' : 'Your next step', content: esc(next), type: chosen ? 'success' : 'info' },
    ctaLabel: chosen ? 'Go To Your Dashboard' : 'Select Your Lawyer',
    ctaUrl: chosen ? p.dashboardUrl : p.selectionUrl,
    footerNote: SIGN_OFF_HTML,
  });
  return { subject, text, html };
}

// ---------------------------------------------------------------------------
// Lawyer selected: the partner who chose, and the other partner
// ---------------------------------------------------------------------------
/** Who at the firm a client should contact, as the admin entered it. */
export interface LawyerClientContact {
  name?: string | null;
  jobTitle?: string | null;
  email?: string | null;
  phone?: string | null;
  preferredMethod?: string | null;
  availability?: string | null;
  instructions?: string | null;
  /** The advice fee as clients read it, VAT included or not. */
  fee?: string | null;
}

function clientContactRows(c?: LawyerClientContact | null): [string, string][] {
  if (!c) return [];
  const rows: [string, string | null | undefined][] = [
    ['Contact person', [c.name, c.jobTitle].filter(Boolean).join(', ')],
    ['Email', c.email],
    ['Telephone', c.phone],
    ['Preferred contact', c.preferredMethod],
    ['Availability', c.availability],
    ['Instructions', c.instructions],
    ['Legal advice fee', c.fee],
  ];
  return rows.filter((r): r is [string, string] => Boolean(r[1]?.trim()));
}

export function buildLawyerSelectedByYouEmail(p: {
  firstName?: string | null;
  caseId: string;
  lawyerName: string;
  firmName?: string | null;
  questionnaireDone: boolean;
  questionnaireUrl: string;
  dashboardUrl: string;
  contact?: LawyerClientContact | null;
}) {
  const lawyer = `${p.lawyerName}${p.firmName ? ` (${p.firmName})` : ''}`;
  const contactRows = clientContactRows(p.contact);
  const contactText = contactRows.length
    ? `\n\nHow to contact ${p.lawyerName}'s office:\n` + contactRows.map(([k, v]) => `${k}: ${v}`).join('\n')
    : '';
  const contactHtml = contactRows.length
    ? '<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;font-size:14px;line-height:1.5">' +
      contactRows
        .map(
          ([k, v]) =>
            `<tr><td style="padding:4px 12px 4px 0;color:#64748b;white-space:nowrap;vertical-align:top">${esc(k)}</td>` +
            `<td style="padding:4px 0;color:#0f172a;font-weight:600">${k === 'Email' ? `<a href="mailto:${esc(v)}">${esc(v)}</a>` : esc(v).replace(/\r?\n/g, '<br/>')}</td></tr>`,
        )
        .join('') +
      '</table>'
    : '';
  const subject = `You Have Selected Your Independent Lawyer – Case ${p.caseId}`;
  const next = p.questionnaireDone
    ? 'Once both of you have completed your pre-lawyer questionnaires and selected your lawyers, your lawyer will review your agreement and contact you to provide independent legal advice.'
    : 'Please also complete your pre-lawyer questionnaire. Once both of you have completed it and selected your lawyers, your lawyer will review your agreement and contact you.';
  const text =
    `${hello(p.firstName)}\n\n` +
    `You have selected ${lawyer} as your independent lawyer for Case ${p.caseId}. We have let them know and shared your case details with them.${contactText}\n\n${next}\n\n` +
    (p.questionnaireDone ? `Go to your dashboard: ${p.dashboardUrl}` : `Complete your pre-lawyer questionnaire: ${p.questionnaireUrl}`) +
    `\n\n${SIGN_OFF_TEXT}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Lawyer Selected',
    heading: 'You Have Selected Your Lawyer',
    icon: '⚖️',
    body: `${helloHtml(p.firstName)}<br/><br/>
           You have selected <strong>${esc(lawyer)}</strong> as your independent lawyer for <strong>Case ${esc(p.caseId)}</strong>. We have let them know and shared your case details with them.`,
    highlightBox: contactHtml
      ? { title: `How to contact ${esc(p.lawyerName)}&#39;s office`, content: contactHtml, type: 'success' }
      : undefined,
    highlightBoxes: [{ title: 'What happens next?', content: esc(next), type: 'info' }],
    ctaLabel: p.questionnaireDone ? 'Go To Your Dashboard' : 'Complete Pre-Lawyer Questionnaire',
    ctaUrl: p.questionnaireDone ? p.dashboardUrl : p.questionnaireUrl,
    footerNote: SIGN_OFF_HTML,
  });
  return { subject, text, html };
}

export function buildPartnerSelectedLawyerEmail(p: {
  firstName?: string | null;
  partnerName: string;
  caseId: string;
  /** This recipient has not chosen their own lawyer yet. */
  stillToChoose: boolean;
  selectionUrl: string;
  dashboardUrl: string;
}) {
  const partner = nameCase(p.partnerName) || 'Your partner';
  const subject = `Your Partner Has Selected Their Lawyer – Case ${p.caseId}`;
  const next = p.stillToChoose
    ? `Your next step: complete your pre-lawyer questionnaire, if you have not already, and select your own independent lawyer. ${INDEPENDENCE_NOTE}`
    : 'You have both selected your lawyers. Once both pre-lawyer questionnaires are complete, your lawyers will begin reviewing your agreement.';
  const text =
    `${hello(p.firstName)}\n\n${partner} has selected their independent lawyer for Case ${p.caseId}.\n\n${next}\n\n` +
    (p.stillToChoose ? `Select your lawyer: ${p.selectionUrl}` : `Go to your dashboard: ${p.dashboardUrl}`) +
    `\n\n${SIGN_OFF_TEXT}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Lawyer Selected',
    heading: `${esc(partner)} Has Selected Their Lawyer`,
    icon: '⚖️',
    body: `${helloHtml(p.firstName)}<br/><br/>
           <strong>${esc(partner)}</strong> has selected their independent lawyer for <strong>Case ${esc(p.caseId)}</strong>.`,
    highlightBox: { title: p.stillToChoose ? 'Your next step' : 'What happens next?', content: esc(next), type: 'info' },
    ctaLabel: p.stillToChoose ? 'Select Your Lawyer' : 'Go To Your Dashboard',
    ctaUrl: p.stillToChoose ? p.selectionUrl : p.dashboardUrl,
    footerNote: SIGN_OFF_HTML,
  });
  return { subject, text, html };
}

// ---------------------------------------------------------------------------
// Lawyer selected: the lawyer, with notes about the case
// ---------------------------------------------------------------------------
export interface LawyerSelectedNotes {
  clientName: string;
  clientEmail?: string | null;
  clientPhone?: string | null;
  partnerName?: string | null;
  side: 'Partner 1' | 'Partner 2';
  service?: string | null;
  weddingDate?: string | null;
  stage: string;
}

export function buildLawyerSelectedNotificationEmail(p: {
  lawyerName: string;
  caseId: string;
  caseUrl: string;
  notes: LawyerSelectedNotes;
  /** The client's introduction, written when they chose this lawyer. */
  message?: string | null;
}) {
  const n = p.notes;
  const intro = p.message?.trim() || '';
  const subject = `You Have Been Selected as Independent Lawyer – Case ${p.caseId}`;
  const rows: Array<[string, string | null | undefined]> = [
    ['Case Number', p.caseId],
    ['Client', `${n.clientName} (${n.side})`],
    ['Client Email', n.clientEmail],
    ['Client Phone', n.clientPhone],
    ['Client\'s Partner', n.partnerName],
    ['Service', n.service],
    ['Anticipated Wedding Date', n.weddingDate],
    ['Current Stage', n.stage],
  ];
  const present = rows.filter(([, v]) => v && String(v).trim());
  const text =
    `Hello ${nameCase(p.lawyerName) || 'there'},\n\n` +
    `${n.clientName} has selected you as their independent lawyer on ${BRAND} for Case ${p.caseId}.` +
    `${intro ? notesText(`Message from ${n.clientName}`, intro) : ''}\n\n` +
    `Notes about the case:\n${present.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n` +
    `The couple's case manager has reviewed the case. Once both partners have completed their pre-lawyer questionnaires and selected their lawyers, the case will be ready for your review.\n\n` +
    (intro && n.clientEmail ? `Reply to this email to answer ${n.clientName} directly (${n.clientEmail}).\n\n` : '') +
    `View the case in your lawyer portal: ${p.caseUrl}\n\nTeam ${BRAND}`;
  const stageNote =
    'The couple&#39;s case manager has reviewed the case. Once both partners have completed their pre-lawyer questionnaires and selected their lawyers, the case will be ready for your review. You can open the case in your lawyer portal at any time.';
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'New Client',
    heading: 'You Have Been Selected as Independent Lawyer',
    icon: '⚖️',
    body: `Hello ${esc(nameCase(p.lawyerName) || 'there')},<br/><br/>
           <strong>${esc(n.clientName)}</strong> has selected you as their independent lawyer on ${BRAND_HTML} for <strong>Case ${esc(p.caseId)}</strong>.` +
      (intro ? `<br/><br/>${stageNote}` : ''),
    detailsList: present.map(([label, v]) => ({ label: esc(label), value: esc(v) })),
    // The client's own words matter most, so they take the highlight.
    highlightBox: intro
      ? notesBox(`Message from ${n.clientName}`, intro, 'info')
      : { title: 'Notes', content: stageNote, type: 'info' },
    ctaLabel: 'View Case',
    ctaUrl: p.caseUrl,
    footerNote:
      (intro && n.clientEmail
        ? `Reply to this email to answer ${esc(n.clientName)} directly (${esc(n.clientEmail)}).<br/><br/>`
        : '') + 'This email contains client details. Please do not forward it.',
  });
  return { subject, text, html };
}

// ---------------------------------------------------------------------------
// A message written to the lawyer by their client or the case manager
// ---------------------------------------------------------------------------
export function buildLawyerMessageEmail(p: {
  lawyerName?: string | null;
  caseId: string;
  caseUrl: string;
  senderName: string;
  senderRole: string;
  senderEmail?: string | null;
  clientName: string;
  message: string;
}) {
  const sender = nameCase(p.senderName);
  const subject = `New Message from ${sender} – Case ${p.caseId}`;
  const reply = p.senderEmail
    ? `Reply to this email to answer ${sender} directly (${p.senderEmail}).`
    : 'Sign in to your lawyer portal to see the case.';
  const text =
    `${hello(p.lawyerName)}\n\n` +
    `${sender} (${p.senderRole}) has sent you a message about Case ${p.caseId}.` +
    `${notesText('Message', p.message)}\n\n` +
    `Client: ${p.clientName}\n\n${reply}\n\nView the case in your lawyer portal: ${p.caseUrl}\n\nTeam ${BRAND}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'New Message',
    heading: 'You Have a New Message',
    icon: '✉️',
    body: `${helloHtml(p.lawyerName)}<br/><br/>
           <strong>${esc(sender)}</strong> (${esc(p.senderRole)}) has sent you a message about <strong>Case ${esc(p.caseId)}</strong>.`,
    highlightBox: notesBox('Message', p.message, 'info'),
    detailsList: [
      { label: 'Case Number', value: esc(p.caseId) },
      { label: 'Client', value: esc(p.clientName) },
      ...(p.senderEmail ? [{ label: 'Reply To', value: esc(p.senderEmail) }] : []),
    ],
    ctaLabel: 'View Case',
    ctaUrl: p.caseUrl,
    footerNote: `${esc(reply)}<br/><br/>This email contains client details. Please do not forward it.`,
  });
  return { subject, text, html };
}

// ---------------------------------------------------------------------------
// A case manager or admin reset a partner's solicitor choice (to that partner)
// ---------------------------------------------------------------------------
export function buildSolicitorSelectionReopenedEmail(p: {
  firstName?: string | null;
  caseId: string;
  previousLawyerName?: string | null;
  reason: string;
  selectionUrl: string;
}) {
  const previous = nameCase(p.previousLawyerName) || '';
  const subject = `Please Choose Your Solicitor Again – Case ${p.caseId}`;
  const lead =
    `Your Case Manager has reopened your solicitor selection for Case ${p.caseId}` +
    (previous ? `, so ${previous} is no longer acting for you.` : '.');
  const ask =
    "Please sign in and choose your independent solicitor again. Your pre-lawyer questionnaire and your partner's choice are unchanged. Your solicitor must be at a different firm from your partner's solicitor.";
  const text =
    `${hello(p.firstName)}\n\n${lead}` +
    notesText('Reason from your Case Manager', p.reason) +
    `\n\n${ask}\n\nChoose your solicitor: ${p.selectionUrl}\n\n${SIGN_OFF_TEXT}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Solicitor Selection Reopened',
    heading: 'Please Choose Your Solicitor Again',
    icon: '⚖️',
    body: `${helloHtml(p.firstName)}<br/><br/>${esc(lead)}`,
    highlightBox: notesBox('Reason from your Case Manager', p.reason, 'warning'),
    highlightBoxes: [{ title: 'What you need to do', content: esc(ask), type: 'info' }],
    ctaLabel: 'Choose Your Solicitor',
    ctaUrl: p.selectionUrl,
    footerNote: 'If you have any questions about this change, reply to your Case Manager or contact our support team.',
  });
  return { subject, text, html };
}

// ---------------------------------------------------------------------------
// A case manager or admin reopened a partner's pre-lawyer questionnaire
// ---------------------------------------------------------------------------
export function buildPreLawyerQuestionnaireReopenedEmail(p: {
  firstName?: string | null;
  caseId: string;
  reason: string;
  questionnaireUrl: string;
}) {
  const subject = `Your Pre-Lawyer Questionnaire Has Been Reopened – Case ${p.caseId}`;
  const lead = `Your Case Manager has reopened your pre-lawyer questionnaire for Case ${p.caseId}.`;
  const ask =
    'Your earlier answers are kept. Please sign in, review or update them, and submit the questionnaire again so your solicitor has the right information.';
  const text =
    `${hello(p.firstName)}\n\n${lead}` +
    notesText('Reason from your Case Manager', p.reason) +
    `\n\n${ask}\n\nOpen your questionnaire: ${p.questionnaireUrl}\n\n${SIGN_OFF_TEXT}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Questionnaire Reopened',
    heading: 'Your Pre-Lawyer Questionnaire Has Been Reopened',
    icon: '📝',
    body: `${helloHtml(p.firstName)}<br/><br/>${esc(lead)}`,
    highlightBox: notesBox('Reason from your Case Manager', p.reason, 'warning'),
    highlightBoxes: [{ title: 'What you need to do', content: esc(ask), type: 'info' }],
    ctaLabel: 'Open Your Questionnaire',
    ctaUrl: p.questionnaireUrl,
    footerNote: 'Please action this as soon as possible to avoid delays.',
  });
  return { subject, text, html };
}

// ---------------------------------------------------------------------------
// A case manager or admin changed a partner's lawyer (to that partner)
// ---------------------------------------------------------------------------
export function buildSolicitorChangedEmail(p: {
  firstName?: string | null;
  caseId: string;
  previousLawyerName?: string | null;
  newLawyerName: string;
  firmName?: string | null;
  reason: string;
  dashboardUrl: string;
}) {
  const previous = nameCase(p.previousLawyerName) || '';
  const next = nameCase(p.newLawyerName) || 'a new solicitor';
  const subject = `Your Solicitor Has Been Changed – Case ${p.caseId}`;
  const lead =
    `Your Case Manager has changed your independent solicitor for Case ${p.caseId}. ` +
    `${next}${p.firmName ? ` (${p.firmName})` : ''} now acts for you` +
    (previous ? ` in place of ${previous}.` : '.');
  const ask = 'Your new solicitor will be in touch. Your pre-lawyer questionnaire is unchanged.';
  const text =
    `${hello(p.firstName)}\n\n${lead}` +
    notesText('Reason from your Case Manager', p.reason) +
    `\n\n${ask}\n\nGo to your dashboard: ${p.dashboardUrl}\n\n${SIGN_OFF_TEXT}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Solicitor Changed',
    heading: 'Your Solicitor Has Been Changed',
    icon: '⚖️',
    body: `${helloHtml(p.firstName)}<br/><br/>${esc(lead)}`,
    highlightBox: notesBox('Reason from your Case Manager', p.reason, 'info'),
    detailsList: [
      { label: 'New Solicitor', value: esc(next) },
      ...(p.firmName ? [{ label: 'Firm', value: esc(p.firmName) }] : []),
      ...(previous ? [{ label: 'Previous Solicitor', value: esc(previous) }] : []),
    ],
    ctaLabel: 'Go To Your Dashboard',
    ctaUrl: p.dashboardUrl,
    footerNote: ask,
  });
  return { subject, text, html };
}

// ---------------------------------------------------------------------------
// The previously chosen solicitor is told they no longer act for the client.
// The reason stays with the client and staff: it may be about the solicitor.
// ---------------------------------------------------------------------------
export function buildLawyerNoLongerInstructedEmail(p: {
  lawyerName?: string | null;
  caseId: string;
  clientName: string;
}) {
  const subject = `You Are No Longer Instructed – Case ${p.caseId}`;
  const lead =
    `${p.clientName} is no longer instructing you as their independent lawyer for Case ${p.caseId}. ` +
    `Their case manager has updated the case, and you no longer have access to it in your lawyer portal.`;
  const ask =
    'Please do not act further on this matter. If you already hold information about the client, please handle it in line with your firm\'s data policy.';
  const text = `${hello(p.lawyerName)}\n\n${lead}\n\n${ask}\n\nThank you for your help.\n\nTeam ${BRAND}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Case Update',
    heading: 'You Are No Longer Instructed on This Case',
    icon: 'ℹ️',
    body: `${helloHtml(p.lawyerName)}<br/><br/>${esc(lead)}`,
    detailsList: [
      { label: 'Case Number', value: esc(p.caseId) },
      { label: 'Client', value: esc(p.clientName) },
    ],
    highlightBoxes: [{ title: 'What this means', content: esc(ask), type: 'info' }],
    footerNote: 'This email contains client details. Please do not forward it.',
  });
  return { subject, text, html };
}

// ---------------------------------------------------------------------------
// EM-010 Independent Legal Representatives Assigned: both partners have
// finished the pre-lawyer stage (replaces the old "First Phase Completed").
// ---------------------------------------------------------------------------
export function buildBothLawyersSelectedEmail(p: {
  firstName?: string | null;
  partnerName: string;
  caseId: string;
  lawyerName?: string | null;
  dashboardUrl: string;
}) {
  const partner = nameCase(p.partnerName) || 'your partner';
  const lawyer = String(p.lawyerName ?? '').trim();
  const subject = `Your Independent Lawyers Have Been Selected – Case ${p.caseId}`;
  const next = lawyer
    ? `Your lawyer, ${lawyer}, will now review your agreement and contact you to provide independent legal advice.`
    : 'Your lawyer will now review your agreement and contact you to provide independent legal advice.';
  const text =
    `${hello(p.firstName)}\n\n` +
    `You and ${partner} have both completed your pre-lawyer questionnaires and selected your independent lawyers for Case ${p.caseId}.\n\n${next}\n\n` +
    `Go to your dashboard: ${p.dashboardUrl}\n\n${SIGN_OFF_TEXT}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Pre-Lawyer Stage Complete',
    heading: 'You Have Both Selected Your Lawyers',
    icon: '✅',
    body: `${helloHtml(p.firstName)}<br/><br/>
           You and <strong>${esc(partner)}</strong> have both completed your pre-lawyer questionnaires and selected your independent lawyers for <strong>Case ${esc(p.caseId)}</strong>.`,
    highlightBox: { title: 'What happens next?', content: esc(next), type: 'success' },
    detailsList: [
      { label: 'Case Number', value: esc(p.caseId) },
      ...(lawyer ? [{ label: 'Your Lawyer', value: esc(lawyer) }] : []),
      { label: 'Stage', value: 'Independent Legal Advice' },
    ],
    ctaLabel: 'Go To Your Dashboard',
    ctaUrl: p.dashboardUrl,
    footerNote: SIGN_OFF_HTML,
  });
  return { subject, text, html };
}

// ---------------------------------------------------------------------------
// Lawyer assigned by a case manager (older flow, assignLawyers)
// ---------------------------------------------------------------------------
export function buildLawyerAssignedByCaseManagerEmail(p: {
  firstName?: string | null;
  caseId: string;
  lawyerName: string;
  priceText?: string | null;
  dashboardUrl: string;
}) {
  const subject = `Your Lawyer Has Been Assigned – Case ${p.caseId}`;
  const text =
    `${hello(p.firstName)}\n\nA lawyer has been assigned to represent you for Case ${p.caseId}.\n\nLawyer: ${p.lawyerName}\n` +
    (p.priceText ? `Fee: ${p.priceText}\n` : '') +
    `\nYour lawyer will contact you shortly to introduce themselves and discuss the next steps.\n\nGo to your dashboard: ${p.dashboardUrl}\n\n${SIGN_OFF_TEXT}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Lawyer Assigned',
    heading: 'Your Lawyer Is Ready',
    icon: '⚖️',
    body: `${helloHtml(p.firstName)}<br/><br/>A lawyer has been assigned to represent you for <strong>Case ${esc(p.caseId)}</strong>. They will contact you shortly to introduce themselves and discuss the next steps.`,
    detailsList: [
      { label: 'Lawyer', value: esc(p.lawyerName) },
      ...(p.priceText ? [{ label: 'Fee', value: esc(p.priceText) }] : []),
    ],
    ctaLabel: 'Go To Your Dashboard',
    ctaUrl: p.dashboardUrl,
    footerNote: SIGN_OFF_HTML,
  });
  return { subject, text, html };
}

// ---------------------------------------------------------------------------
// Case remains incomplete after inactivity: reminder to the partner(s)
// ---------------------------------------------------------------------------
export function buildInactivityReminderEmail(p: {
  firstName?: string | null;
  caseId: string;
  daysInactive: number;
  nextStep: string;
  continueUrl: string;
}) {
  const subject = `Reminder: Continue Your Prenuptial Agreement – Case ${p.caseId}`;
  const text =
    `${hello(p.firstName)}\n\n` +
    `There has been no activity on Case ${p.caseId} for ${p.daysInactive} days. Your progress is saved, so you can pick up where you left off at any time.\n\n` +
    `Your next step: ${p.nextStep}\n\nContinue your agreement: ${p.continueUrl}\n\n${SIGN_OFF_TEXT}`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Gentle Reminder',
    heading: 'Your Agreement Is Waiting for You',
    icon: '⏳',
    body: `${helloHtml(p.firstName)}<br/><br/>
           There has been no activity on <strong>Case ${esc(p.caseId)}</strong> for ${p.daysInactive} days. Your progress is saved, so you can pick up where you left off at any time.`,
    highlightBox: { title: 'Your next step', content: esc(p.nextStep), type: 'info' },
    ctaLabel: 'Continue Your Agreement',
    ctaUrl: p.continueUrl,
    footerNote: SIGN_OFF_HTML,
  });
  return { subject, text, html };
}

// ---------------------------------------------------------------------------
// Inactive cases report for admins
// ---------------------------------------------------------------------------
export interface InactiveCaseRow {
  caseId: string;
  partners: string;
  stage: string;
  lastActivity: string;
  daysInactive: number;
  remindersSent: number;
  reminderLimitReached: boolean;
  url: string;
}

export function buildInactiveCasesReportEmail(p: { rows: InactiveCaseRow[]; thresholdDays: number; reportUrl: string }) {
  const subject = `Inactive Cases Report – ${p.rows.length} case${p.rows.length === 1 ? '' : 's'} with no activity for ${p.thresholdDays}+ days`;
  const text =
    `These cases have had no activity for ${p.thresholdDays} days or more. The partners were sent a reminder.\n\n` +
    p.rows
      .map(
        (r) =>
          `${r.caseId} | ${r.partners} | ${r.stage} | last activity ${r.lastActivity} (${r.daysInactive} days) | reminders sent: ${r.remindersSent}${r.reminderLimitReached ? ' (limit reached, no more reminders)' : ''}\n${r.url}`,
      )
      .join('\n\n') +
    `\n\n${BRAND}`;
  const cell = 'padding:8px 6px;border-bottom:1px solid #F1F5F9;font-size:12px;text-align:left;vertical-align:top;';
  const table = `<table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:16px 0;border:1px solid #E2E8F0;border-radius:8px;">
      <tr style="background:#F8FAFC;">
        <th style="${cell}">Case</th><th style="${cell}">Partners</th><th style="${cell}">Stage</th><th style="${cell}">Inactive</th><th style="${cell}">Reminders</th>
      </tr>
      ${p.rows
        .map(
          (r) => `<tr>
        <td style="${cell}"><a href="${esc(r.url)}">${esc(r.caseId)}</a></td>
        <td style="${cell}">${esc(r.partners)}</td>
        <td style="${cell}">${esc(r.stage)}</td>
        <td style="${cell}">${r.daysInactive} days<br/><span style="color:#64748B;">since ${esc(r.lastActivity)}</span></td>
        <td style="${cell}">${r.remindersSent}${r.reminderLimitReached ? '<br/><span style="color:#B91C1C;">limit reached</span>' : ''}</td>
      </tr>`,
        )
        .join('')}
    </table>`;
  const html = buildLetsPrenupEmailHtml({
    eyebrow: 'Admin Report',
    heading: 'Inactive Cases',
    icon: '📋',
    body: `These cases have had no activity for <strong>${p.thresholdDays} days or more</strong>. The partners were just sent a reminder to continue.${table}Cases marked <em>limit reached</em> will not be sent any more automatic reminders; they may need a call from the team.`,
    ctaLabel: 'Open Cases',
    ctaUrl: p.reportUrl,
  });
  return { subject, text, html };
}
