// src/mail/mail.service.ts
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import nodemailer from 'nodemailer';
import Mail from 'nodemailer/lib/mailer';
import AWS from 'aws-sdk';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import * as fs from 'fs';
import * as path from 'path';
import { User, UserDocument } from '../users/schemas/user.schema';
import { getDisplayCaseId } from '../utils/case-number.util';
import { describeLawyerFee } from '../cases/lawyer-fees';
import { WORKFLOW_STATUS_LABELS } from '../tracking/labels';
import { buildLetsPrenupEmailHtml, EmailLayoutOptions } from './templates/email-builder';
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
  InactiveCaseRow,
  LawyerSelectedNotes,
} from './templates/couple.templates';
import { BRAND, BRAND_HTML, esc, formatEmailDate, nameCase } from './templates/template-utils';
import { buildLawyerWelcomeEmail, buildPasswordChangedEmail, buildPasswordResetEmail } from './templates/account.templates';

// ---------------------------------------------------------------------------
// Shared HTML email layout – matches Let's Prenup brand design
// ---------------------------------------------------------------------------
function buildEmailHtml(opts: EmailLayoutOptions): string {
  return buildLetsPrenupEmailHtml(opts);
}

/** A user as the emails need them. */
interface MailUser {
  id: string;
  email: string | null;
  name: string;
  firstName?: string;
  role?: string;
  active?: boolean;
}

/**
 * Pages in the client portal that emails link to. Partner 1 and Partner 2
 * use the same paths for their own steps.
 */
export const CLIENT_PATHS = {
  dashboard: '/dashboard',
  finalReview: '/dashboard/final-review-confirmation',
  preLawyerQuestionnaire: '/dashboard/lawyer-questionaries',
  lawyerSelection: '/dashboard/lawyer-selection',
} as const;

/** Stage names as the case manager portal shows them. */
const stageLabel = (status?: string | null) =>
  status === 'COUPLE_SUBMITTED'
    ? 'Case Manager Review'
    : (status && WORKFLOW_STATUS_LABELS[status]) || status || 'Unknown';

@Injectable()
export class MailService implements OnModuleInit {
  private transporter: Mail | null = null;
  private readonly logger = new Logger(MailService.name);
  private fromAddress: string | null = null;

  constructor(private config: ConfigService, @InjectModel(User.name) private userModel: Model<UserDocument>) { }

  onModuleInit() {
    const accessKey = this.config.get<string>('AWS_ACCESS_KEY') || this.config.get<string>('AWS_ACCESS_KEY_ID');
    const secretKey = this.config.get<string>('AWS_SECRET_ACCESS_KEY') || this.config.get<string>('AWS_SECRET_KEY');
    const region = this.config.get<string>('AWS_REGION');
    const from = (this.config.get<string>('EMAIL_USER') || this.config.get<string>('MAIL_FROM') || this.config.get<string>('FROM_EMAIL') || '').trim();
    this.fromAddress = from || null;

    // MAIL_TRANSPORT=json keeps every email local (logged, never sent), so a
    // developer can use the real S3 keys without emailing anyone.
    const forceJson = (this.config.get<string>('MAIL_TRANSPORT') || '').trim().toLowerCase() === 'json';
    if (forceJson || !accessKey || !secretKey || !region) {
      this.logger.warn(
        forceJson
          ? 'MAIL_TRANSPORT=json: emails are not sent.'
          : 'AWS SES not configured; using jsonTransport for development.',
      );
      this.transporter = nodemailer.createTransport({ jsonTransport: true } as any);
      return;
    }

    if (!this.fromAddress) {
      this.logger.error('No from address configured (EMAIL_USER/MAIL_FROM/FROM_EMAIL).');
      throw new Error('MAIL_FROM not configured');
    }

    AWS.config.update({ accessKeyId: accessKey, secretAccessKey: secretKey, region });
    const ses = new AWS.SES({ apiVersion: '2010-12-01' });

    this.transporter = nodemailer.createTransport({ SES: { ses, aws: AWS } } as any);
    this.logger.log(`MailService initialized (SES region=${region}, from=${this.fromAddress})`);
  }

  private async sendRaw(opts: { to: string; cc?: string[]; subject: string; text?: string; html?: string; replyTo?: string }) {
    const { to, subject, text, html, replyTo } = opts;
    const cc = (opts.cc ?? []).filter((e) => e && e.toLowerCase() !== to?.toLowerCase());
    if (!this.transporter) {
      this.logger.warn(`(dev) would send email to=${to}${cc.length ? ` cc=${cc.join(',')}` : ''} subject=${subject}`);
      return { dev: true };
    }
    if (!this.fromAddress) throw new Error('Mail from address not configured');
    if (!to || typeof to !== 'string') throw new Error('Invalid recipient');

    const logoCandidates = [
      path.join(__dirname, 'assets/logo-heart.png'),
      path.join(__dirname, '../mail/assets/logo-heart.png'),
      path.join(process.cwd(), 'src/mail/assets/logo-heart.png'),
      path.join(process.cwd(), 'public/images/logo-heart.png'),
    ];
    const logoFile = logoCandidates.find((p) => fs.existsSync(p));
    const attachments: any[] = [];
    if (logoFile) {
      attachments.push({
        filename: 'logo-heart.png',
        path: logoFile,
        cid: 'company-logo@letsprenup',
      });
    }

    const mailOptions: any = {
      from: this.fromAddress,
      to,
      ...(cc.length ? { cc } : {}),
      subject,
      text,
      html,
      replyTo: replyTo || this.fromAddress,
      attachments,
    };
    try {
      const info = await (this.transporter as any).sendMail(mailOptions);
      this.logger.log(`Email sent to=${to}${cc.length ? ` cc=${cc.join(',')}` : ''} subject=${subject} id=${(info as any)?.messageId ?? 'n/a'}`);
      return info;
    } catch (err) {
      this.logger.error(`Failed to send email to ${to} subject=${subject}`, err as any);
      throw err;
    }
  }

  async sendMail(to: string, subject: string, text: string, html?: string, replyTo?: string) {
    return this.sendRaw({ to, subject, text, html, replyTo });
  }

  private async resolveEmail(ref: any, fallback?: string): Promise<string | null> {
    try {
      if (!ref && fallback) return fallback;
      if (ref && typeof ref === 'object') {
        const maybe = (ref as any).email;
        if (typeof maybe === 'string' && maybe.trim()) return maybe.trim();
        const id = (ref as any)._id ?? (ref as any).id;
        if (id && this.userModel) {
          const u = await this.userModel.findById(id).select('email').lean().exec() as { email?: string } | null;
          if (u && u.email) return String(u.email).trim();
        }
      }
      if (typeof ref === 'string') {
        if (ref.includes('@')) return ref.trim();
        if (this.userModel) {
          const u = await this.userModel.findById(ref).select('email').lean().exec() as { email?: string } | null;
          if (u && u.email) return String(u.email).trim();
        }
      }
      if (ref && typeof ref.toString === 'function' && this.userModel) {
        const maybe = ref.toString();
        if (!maybe.includes('@')) {
          const u = await this.userModel.findById(maybe).select('email').lean().exec() as { email?: string } | null;
          if (u && u.email) return String(u.email).trim();
        }
      }
    } catch (err) {
      this.logger.warn('resolveEmail error', err as any);
    }
    return fallback ?? null;
  }

  /** EM-002: the invitation to Partner 2. */
  async sendInvite(to: string, inviteUrl: string, opts?: { inviterName?: string; partnerName?: string; personalMessage?: string; targetWeddingDate?: string; existingAccount?: boolean }) {
    const inviterName = opts?.inviterName || 'Your partner';
    const { subject, text, html } = buildPartnerInviteEmail({
      inviterName,
      partnerName: opts?.partnerName,
      inviteUrl,
      personalMessage: opts?.personalMessage,
      targetWeddingDate: opts?.targetWeddingDate,
      existingAccount: opts?.existingAccount,
    });
    return this.sendRaw({ to, subject, text, html });
  }

  async sendPartnerInvite(to: string, inviteUrl: string, opts?: { inviterName?: string; partnerName?: string; personalMessage?: string; targetWeddingDate?: string; existingAccount?: boolean }) {
    return this.sendInvite(to, inviteUrl, opts);
  }

  async sendPartnerJoinedNotification(to: string, ownerName: string, partnerName: string, dashboardUrl: string) {
    const { subject, text, html } = buildPartnerJoinedEmail({
      ownerName: ownerName || 'there',
      partnerName: partnerName || 'Your partner',
      dashboardUrl,
    });
    return this.sendRaw({ to, subject, text, html });
  }

  async sendPartnerReminder(to: string, inviterName: string, partnerName: string, continueUrl: string) {
    const { subject, text, html } = buildPartnerReminderEmail({
      inviterName: inviterName || 'Your Partner',
      partnerName: partnerName || 'there',
      continueUrl,
    });
    return this.sendRaw({ to, subject, text, html });
  }

  /**
   * EM-005, reviewer's copy: Partner 1 sent the information to Partner 2 for
   * the first time. `notes` is the sender's message, if they wrote one.
   */
  async sendHandshakeReviewRequest(to: string, recipientName: string, submitterName: string, caseId: string, reviewUrl: string, notes?: string | null) {
    const { subject, text, html } = buildHandshakeReviewRequestEmail({
      recipientName: recipientName || 'there',
      submitterName: submitterName || 'Your partner',
      caseId: caseId || 'N/A',
      reviewUrl,
      notes,
    });
    return this.sendRaw({ to, subject, text, html });
  }

  /** EM-005, sender's copy: your information is with your partner. */
  async sendSubmissionPendingPartner(to: string, submitterName: string, partnerName: string, caseId: string, caseUrl: string, notes?: string | null) {
    const { subject, text, html } = buildSubmissionPendingPartnerEmail({
      submitterName: submitterName || 'there',
      partnerName: partnerName || 'your partner',
      caseId: caseId || 'N/A',
      caseUrl,
      notes,
    });
    return this.sendRaw({ to, subject, text, html });
  }

  /**
   * Corrections requested: the reviewer chose "Make Changes". Sent to the
   * partner who had sent the information.
   */
  async sendPartnerMakingChanges(to: string, recipientName: string, partnerName: string, caseId: string, dashboardUrl: string, notes?: string | null) {
    const { subject, text, html } = buildPartnerMakingChangesEmail({
      recipientName: recipientName || 'there',
      partnerName: partnerName || 'Your partner',
      caseId: caseId || 'N/A',
      dashboardUrl,
      notes,
    });
    return this.sendRaw({ to, subject, text, html });
  }

  /**
   * Corrected questionnaire resubmitted: sent to the partner who now reviews
   * it, with the note explaining the changes.
   */
  async sendPartnerMadeChanges(to: string, recipientName: string, partnerName: string, caseId: string, reviewUrl: string, notes?: string | null) {
    const { subject, text, html } = buildPartnerMadeChangesEmail({
      recipientName: recipientName || 'there',
      partnerName: partnerName || 'Your partner',
      caseId: caseId || 'N/A',
      reviewUrl,
      notes,
    });
    return this.sendRaw({ to, subject, text, html });
  }

  /** Corrected questionnaire resubmitted: the resubmitting partner's copy. */
  async sendUpdatedFormsSubmitted(to: string, submitterName: string, partnerName: string, caseId: string, caseUrl: string, notes?: string | null) {
    const { subject, text, html } = buildUpdatedFormsSubmittedEmail({
      submitterName: submitterName || 'there',
      partnerName: partnerName || 'your partner',
      caseId: caseId || 'N/A',
      caseUrl,
      notes,
    });
    return this.sendRaw({ to, subject, text, html });
  }

  /**
   * EM-006: both partners approved the final review. Sent to each of them.
   * There is no client page for the draft yet, so the button opens the
   * dashboard unless a link is given.
   */
  async sendMutualSubmitCompleted(caseDoc: any, draftAgreementUrl?: string) {
    if (!caseDoc) return;
    const caseId = getDisplayCaseId(caseDoc);
    const url = draftAgreementUrl || this.appUrl(CLIENT_PATHS.dashboard);
    const { p1, p2 } = await this.coupleOf(caseDoc);

    const sends: Promise<unknown>[] = [];
    if (p1?.email) {
      const mail = buildMutualSubmitCompletedEmail({
        userName: p1.firstName || 'there',
        partnerName: p2?.firstName || 'your partner',
        caseId,
        draftAgreementUrl: url,
      });
      sends.push(this.sendRaw({ to: p1.email, ...mail }).catch(() => null));
    }
    if (p2?.email && p2.email !== p1?.email) {
      const mail = buildMutualSubmitCompletedEmail({
        userName: p2.firstName || 'there',
        partnerName: p1?.firstName || 'your partner',
        caseId,
        draftAgreementUrl: url,
      });
      sends.push(this.sendRaw({ to: p2.email, ...mail }).catch(() => null));
    }
    await Promise.all(sends);
  }

  /** EM-001: welcome and email verification code (also used for a resend). */
  async sendVerificationOtp(email: string, otp: string, opts?: { expiresAt?: Date; firstName?: string | null }) {
    const minutes = opts?.expiresAt ? Math.max(1, Math.round((opts.expiresAt.getTime() - Date.now()) / 60_000)) : null;
    const expiryText = minutes
      ? `This code expires in ${minutes} minute${minutes === 1 ? '' : 's'}.`
      : 'This code expires shortly.';
    const mail = buildWelcomeVerificationEmail({ firstName: opts?.firstName, otp, expiryText });
    return this.sendRaw({ to: email, ...mail });
  }

  /**
   * EM-003: Partner 2 registered from the invitation with the invited email
   * address, which the invitation link already proved, so there is no code
   * to send: this is their welcome.
   */
  async sendPartnerWelcome(to: string, opts: { firstName?: string | null; inviterName?: string | null }) {
    const mail = buildPartnerWelcomeEmail({
      firstName: opts.firstName,
      inviterName: opts.inviterName,
      dashboardUrl: this.appUrl(CLIENT_PATHS.dashboard),
    });
    return this.sendRaw({ to, ...mail });
  }

  /** EM-004: payment confirmation and receipt, to the payer. */
  async sendPaymentConfirmed(
    to: string,
    p: { firstName?: string | null; paymentId: string; amount: string; paidAt?: Date | string | null; serviceName?: string | null },
  ) {
    const mail = buildPaymentConfirmedEmail({
      firstName: p.firstName,
      paymentId: p.paymentId,
      amount: p.amount,
      paymentDate: formatEmailDate(p.paidAt ?? new Date()),
      serviceName: p.serviceName,
      dashboardUrl: this.appUrl(CLIENT_PATHS.dashboard),
    });
    return this.sendRaw({ to, ...mail });
  }

  /** Payment failed: payment action required, to the payer. */
  async sendPaymentFailed(
    to: string,
    p: { firstName?: string | null; amount?: string | null; reason?: string | null; attemptedAt?: Date | null },
  ) {
    const mail = buildPaymentFailedEmail({
      firstName: p.firstName,
      amount: p.amount,
      reason: p.reason,
      attemptedAt: formatEmailDate(p.attemptedAt ?? new Date()),
      dashboardUrl: this.appUrl(CLIENT_PATHS.dashboard),
    });
    return this.sendRaw({ to, ...mail });
  }

  async sendReset(email: string, resetUrl: string, opts?: { expiryHours?: number }) {
    return this.sendRaw({ to: email, ...buildPasswordResetEmail({ resetUrl, expiryHours: opts?.expiryHours }) });
  }

  async sendPasswordChanged(email: string) {
    return this.sendRaw({ to: email, ...buildPasswordChangedEmail({ email }) });
  }

  /**
   * Welcome email for a lawyer account an admin created. It carries a sign-in
   * link and a one-time link to choose a password; it never contains a password.
   */
  async sendLawyerWelcome(
    to: string,
    opts: { name: string; companyName?: string; loginUrl: string; setPasswordUrl: string; expiryHours: number },
  ) {
    return this.sendRaw({ to, ...buildLawyerWelcomeEmail({ to, ...opts }) });
  }

  /**
   * An email from the admin email test page: the real design with sample
   * data, its subject marked as a test.
   */
  async sendTestEmail(to: string, mail: { subject: string; text?: string; html?: string }) {
    return this.sendRaw({ to, ...mail, subject: `[TEST] ${mail.subject}` });
  }

  /**
   * EM-010: both partners have submitted the pre-lawyer questionnaire and
   * each has chosen a lawyer. Each partner is told the name of their own
   * lawyer. (This replaced the old "First Phase Completed" email, which asked
   * them to do the step they had just finished.)
   */
  async sendFirstPhaseCompletedForCase(caseDoc: any, lawyerNames?: { p1?: string | null; p2?: string | null }) {
    if (!caseDoc) return;
    const caseId = getDisplayCaseId(caseDoc);
    const { p1, p2 } = await this.coupleOf(caseDoc);
    const dashboardUrl = this.appUrl(CLIENT_PATHS.dashboard);
    const sends: Promise<unknown>[] = [];
    if (p1?.email) {
      const mail = buildBothLawyersSelectedEmail({
        firstName: p1.firstName,
        partnerName: p2?.firstName || 'your partner',
        caseId,
        lawyerName: lawyerNames?.p1,
        dashboardUrl,
      });
      sends.push(this.sendRaw({ to: p1.email, ...mail }).catch(() => null));
    }
    if (p2?.email && p2.email !== p1?.email) {
      const mail = buildBothLawyersSelectedEmail({
        firstName: p2.firstName,
        partnerName: p1?.firstName || 'your partner',
        caseId,
        lawyerName: lawyerNames?.p2,
        dashboardUrl,
      });
      sends.push(this.sendRaw({ to: p2.email, ...mail }).catch(() => null));
    }
    await Promise.all(sends);
  }

  /** EM-011 / EM-012: you completed your pre-lawyer questionnaire. */
  async sendPreLawyerQuestionnaireCompleted(to: string, p: { firstName?: string | null; caseId: string; chosenLawyer?: string | null }) {
    const mail = buildPreLawyerQuestionnaireCompletedEmail({
      firstName: p.firstName,
      caseId: p.caseId,
      chosenLawyer: p.chosenLawyer,
      selectionUrl: this.appUrl(CLIENT_PATHS.lawyerSelection),
      dashboardUrl: this.appUrl(CLIENT_PATHS.dashboard),
    });
    return this.sendRaw({ to, ...mail });
  }

  /**
   * A partner chose their lawyer. The lawyer gets the case notes, the partner
   * who chose gets a confirmation, and the other partner is told (without the
   * lawyer's name: each side's advice is independent).
   */
  async sendLawyerSelected(
    caseDoc: any,
    p: {
      side: 'P1' | 'P2';
      // The whole lawyer record: the chooser's email carries the client contact details and fee.
      lawyer: { name?: string; firstName?: string; workEmail?: string; directEmail?: string; publicEmail?: string; company?: any; [key: string]: any };
      questionnaireDone: boolean;
      otherHasChosen: boolean;
      service?: string | null;
      stage?: string | null;
      /** The partner's introduction, written when they chose the lawyer. */
      message?: string | null;
    },
  ): Promise<boolean> {
    if (!caseDoc) return false;
    const caseId = getDisplayCaseId(caseDoc);
    const id = String(caseDoc?._id ?? caseDoc?.id ?? '');
    const { p1, p2 } = await this.coupleOf(caseDoc);
    const chooser = p.side === 'P1' ? p1 : p2;
    const other = p.side === 'P1' ? p2 : p1;
    const lawyerName = p.lawyer?.name || [p.lawyer?.firstName].filter(Boolean).join(' ') || 'your lawyer';
    const firmName = p.lawyer?.company && typeof p.lawyer.company === 'object' ? p.lawyer.company.name : null;
    const lawyerAddress = this.lawyerAddressOf(p.lawyer);

    const sends: Promise<unknown>[] = [];
    // Whether the lawyer's email (and so the partner's introduction) went out.
    let lawyerSend: Promise<boolean> = Promise.resolve(false);
    if (lawyerAddress) {
      const wedding = caseDoc?.partnerInviteDetails?.targetWeddingDate;
      const notes: LawyerSelectedNotes = {
        clientName: chooser?.name || (p.side === 'P1' ? 'Partner 1' : 'Partner 2'),
        clientEmail: chooser?.email,
        clientPhone: chooser?.phone,
        partnerName: other?.name,
        side: p.side === 'P1' ? 'Partner 1' : 'Partner 2',
        service: p.service,
        weddingDate: wedding ? formatEmailDate(wedding) : null,
        stage: p.stage || stageLabel(caseDoc?.workflowStatus),
      };
      const mail = buildLawyerSelectedNotificationEmail({
        lawyerName,
        caseId,
        caseUrl: `${this.frontendUrl()}/lawyer/assigned-cases/case/${id}`,
        notes,
        message: p.message,
      });
      // With an introduction, the lawyer's reply goes straight to the client.
      const replyTo = p.message && chooser?.email ? chooser.email : undefined;
      lawyerSend = this.sendRaw({ ...lawyerAddress, ...mail, replyTo })
        .then(() => true)
        .catch((err) => {
          this.logger.error(`Case ${caseId}: the lawyer selected email failed: ${err?.message ?? err}`);
          return false;
        });
      sends.push(lawyerSend);
    } else {
      this.logger.warn(`Case ${caseId}: the chosen lawyer has no email address, so they were not told`);
    }
    if (chooser?.email) {
      const l: any = p.lawyer ?? {};
      const contactName = [l.clientContactFirstName, l.clientContactLastName].filter(Boolean).join(' ');
      const mail = buildLawyerSelectedByYouEmail({
        firstName: chooser.firstName,
        caseId,
        lawyerName,
        firmName,
        contact: {
          name: contactName || null,
          jobTitle: l.clientContactJobTitle,
          email: l.clientContactEmail,
          phone: l.clientContactPhone,
          preferredMethod: l.clientContactPreferredMethod,
          availability: l.clientContactAvailability,
          instructions: l.clientContactInstructions,
          fee: describeLawyerFee(l),
        },
        questionnaireDone: p.questionnaireDone,
        questionnaireUrl: this.appUrl(CLIENT_PATHS.preLawyerQuestionnaire),
        dashboardUrl: this.appUrl(CLIENT_PATHS.dashboard),
      });
      sends.push(this.sendRaw({ to: chooser.email, ...mail }).catch(() => null));
    }
    if (other?.email && other.email !== chooser?.email) {
      const mail = buildPartnerSelectedLawyerEmail({
        firstName: other.firstName,
        partnerName: chooser?.firstName || 'Your partner',
        caseId,
        stillToChoose: !p.otherHasChosen,
        selectionUrl: this.appUrl(CLIENT_PATHS.lawyerSelection),
        dashboardUrl: this.appUrl(CLIENT_PATHS.dashboard),
      });
      sends.push(this.sendRaw({ to: other.email, ...mail }).catch(() => null));
    }
    await Promise.all(sends);
    return lawyerSend;
  }

  /** The lawyer's own address: their work address first. */
  private lawyerEmailOf(lawyer: { workEmail?: string; directEmail?: string; publicEmail?: string } | null | undefined) {
    return [lawyer?.workEmail, lawyer?.directEmail, lawyer?.publicEmail]
      .map((e) => (typeof e === 'string' ? e.trim() : ''))
      .find((e) => e.includes('@'));
  }

  /**
   * Everyone an email to a lawyer goes to: the lawyer, and the firm's client
   * contact (a PA or assistant, from the lawyer's profile) when that contact
   * has an address of their own. Shown to the sender before they send.
   */
  lawyerRecipients(lawyer: any): Array<{ name: string | null; role: 'lawyer' | 'contact'; jobTitle: string | null; email: string }> {
    const out: Array<{ name: string | null; role: 'lawyer' | 'contact'; jobTitle: string | null; email: string }> = [];
    const own = this.lawyerEmailOf(lawyer);
    if (own) {
      const name = lawyer?.name || [lawyer?.firstName, lawyer?.lastName].filter(Boolean).join(' ') || null;
      out.push({ name, role: 'lawyer', jobTitle: lawyer?.jobTitle || null, email: own });
    }
    const contact = typeof lawyer?.clientContactEmail === 'string' ? lawyer.clientContactEmail.trim() : '';
    if (contact.includes('@') && !out.some((r) => r.email.toLowerCase() === contact.toLowerCase())) {
      const name = [lawyer?.clientContactFirstName, lawyer?.clientContactLastName].filter(Boolean).join(' ') || null;
      out.push({ name, role: 'contact', jobTitle: lawyer?.clientContactJobTitle || null, email: contact });
    }
    return out;
  }

  /** `to` and `cc` for an email to a lawyer and their client contact. */
  private lawyerAddressOf(lawyer: any): { to: string; cc: string[] } | null {
    const [first, ...rest] = this.lawyerRecipients(lawyer);
    return first ? { to: first.email, cc: rest.map((r) => r.email) } : null;
  }

  /**
   * A message from a partner, or from staff, to the lawyer acting for that
   * partner. Replies go to the sender. False when the lawyer has no email
   * address; throws when the email could not be sent.
   */
  async sendLawyerMessage(
    caseDoc: any,
    p: {
      side: 'P1' | 'P2';
      lawyer: { name?: string; workEmail?: string; directEmail?: string; publicEmail?: string };
      senderId: string;
      fromStaff: boolean;
      message: string;
    },
  ): Promise<boolean> {
    const address = this.lawyerAddressOf(p.lawyer);
    if (!address) return false;

    const [{ p1, p2 }, sender] = await Promise.all([this.coupleOf(caseDoc), this.resolveUser(p.senderId)]);
    const client = p.side === 'P1' ? p1 : p2;
    const side = p.side === 'P1' ? 'Partner 1' : 'Partner 2';
    const mail = buildLawyerMessageEmail({
      lawyerName: p.lawyer?.name,
      caseId: getDisplayCaseId(caseDoc),
      caseUrl: `${this.frontendUrl()}/lawyer/assigned-cases/case/${String(caseDoc?._id ?? caseDoc?.id ?? '')}`,
      senderName: sender?.name || (p.fromStaff ? 'The case manager' : side),
      senderRole: !p.fromStaff ? 'your client' : sender?.role === 'case_manager' ? 'case manager' : `${BRAND} team`,
      senderEmail: sender?.email,
      clientName: `${nameCase(client?.name) || side} (${side})`,
      message: p.message,
    });
    await this.sendRaw({ ...address, ...mail, replyTo: sender?.email ?? undefined });
    return true;
  }

  private lawyerNameOf(l: any): string {
    return l ? l.name || [l.firstName, l.lastName].filter(Boolean).join(' ').trim() || '' : '';
  }

  /** The previous solicitor (and their client contact) is told they no longer act. */
  private async tellLawyerNoLongerInstructed(caseDoc: any, lawyer: any, clientName: string): Promise<boolean> {
    const address = this.lawyerAddressOf(lawyer);
    if (!address) return false;
    const mail = buildLawyerNoLongerInstructedEmail({
      lawyerName: this.lawyerNameOf(lawyer),
      caseId: getDisplayCaseId(caseDoc),
      clientName,
    });
    return this.sendRaw({ ...address, ...mail })
      .then(() => true)
      .catch((err) => {
        this.logger.error(`Case ${getDisplayCaseId(caseDoc)}: the "no longer instructed" email failed: ${err?.message ?? err}`);
        return false;
      });
  }

  /**
   * A case manager or admin reset one partner's solicitor choice: the partner
   * is asked to choose again, and the previous solicitor is told.
   */
  async sendSolicitorSelectionReopened(
    caseDoc: any,
    p: { side: 'P1' | 'P2'; previousLawyer: any; reason: string },
  ): Promise<{ partner: boolean; lawyer: boolean }> {
    const { p1, p2 } = await this.coupleOf(caseDoc);
    const client = p.side === 'P1' ? p1 : p2;
    const side = p.side === 'P1' ? 'Partner 1' : 'Partner 2';
    const partnerSend = client?.email
      ? this.sendRaw({
          to: client.email,
          ...buildSolicitorSelectionReopenedEmail({
            firstName: client.firstName,
            caseId: getDisplayCaseId(caseDoc),
            previousLawyerName: this.lawyerNameOf(p.previousLawyer),
            reason: p.reason,
            selectionUrl: this.appUrl(CLIENT_PATHS.lawyerSelection),
          }),
        }).then(() => true, () => false)
      : Promise.resolve(false);
    const lawyerSend = p.previousLawyer
      ? this.tellLawyerNoLongerInstructed(caseDoc, p.previousLawyer, `${nameCase(client?.name) || side} (${side})`)
      : Promise.resolve(false);
    const [partner, lawyer] = await Promise.all([partnerSend, lawyerSend]);
    return { partner, lawyer };
  }

  /** A case manager or admin reopened one partner's pre-lawyer questionnaire. */
  async sendPreLawyerQuestionnaireReopened(
    caseDoc: any,
    p: { side: 'P1' | 'P2'; reason: string },
  ): Promise<boolean> {
    const { p1, p2 } = await this.coupleOf(caseDoc);
    const client = p.side === 'P1' ? p1 : p2;
    if (!client?.email) return false;
    const mail = buildPreLawyerQuestionnaireReopenedEmail({
      firstName: client.firstName,
      caseId: getDisplayCaseId(caseDoc),
      reason: p.reason,
      questionnaireUrl: this.appUrl(CLIENT_PATHS.preLawyerQuestionnaire),
    });
    return this.sendRaw({ to: client.email, ...mail }).then(() => true, () => false);
  }

  /**
   * A case manager or admin changed one partner's lawyer: the partner is told
   * who acts for them now, and the previous solicitor is told they no longer do.
   */
  async sendSolicitorChanged(
    caseDoc: any,
    p: { side: 'P1' | 'P2'; previousLawyer: any; newLawyer: any; reason: string },
  ): Promise<{ partner: boolean; lawyer: boolean }> {
    const { p1, p2 } = await this.coupleOf(caseDoc);
    const client = p.side === 'P1' ? p1 : p2;
    const side = p.side === 'P1' ? 'Partner 1' : 'Partner 2';
    const company = p.newLawyer?.company;
    const firmName = company && typeof company === 'object' ? company.name : null;
    const partnerSend = client?.email
      ? this.sendRaw({
          to: client.email,
          ...buildSolicitorChangedEmail({
            firstName: client.firstName,
            caseId: getDisplayCaseId(caseDoc),
            previousLawyerName: this.lawyerNameOf(p.previousLawyer),
            newLawyerName: this.lawyerNameOf(p.newLawyer),
            firmName,
            reason: p.reason,
            dashboardUrl: this.appUrl(CLIENT_PATHS.dashboard),
          }),
        }).then(() => true, () => false)
      : Promise.resolve(false);
    const lawyerSend = p.previousLawyer
      ? this.tellLawyerNoLongerInstructed(caseDoc, p.previousLawyer, `${nameCase(client?.name) || side} (${side})`)
      : Promise.resolve(false);
    const [partner, lawyer] = await Promise.all([partnerSend, lawyerSend]);
    return { partner, lawyer };
  }

  /** Inactivity reminder to one partner. */
  async sendInactivityReminder(to: string, p: { firstName?: string | null; caseId: string; daysInactive: number; nextStep: string; path?: string }) {
    const mail = buildInactivityReminderEmail({
      firstName: p.firstName,
      caseId: p.caseId,
      daysInactive: p.daysInactive,
      nextStep: p.nextStep,
      continueUrl: this.appUrl(p.path || CLIENT_PATHS.dashboard),
    });
    return this.sendRaw({ to, ...mail });
  }

  /** Inactive cases report, to every active admin. */
  async sendInactiveCasesReport(rows: InactiveCaseRow[], thresholdDays: number) {
    if (!rows.length) return;
    const admins = await this.userModel
      .find({ role: { $in: ['admin', 'superadmin'] }, active: { $ne: false } }, { email: 1 })
      .lean()
      .exec() as Array<{ email?: string }>;
    const to = Array.from(new Set(admins.map((a) => a.email?.trim()).filter((e): e is string => !!e)));
    if (!to.length) {
      this.logger.warn('Inactive cases report: no active admin to send it to');
      return;
    }
    const mail = buildInactiveCasesReportEmail({ rows, thresholdDays, reportUrl: `${this.frontendUrl()}/admin/cases` });
    await Promise.all(to.map((email) => this.sendRaw({ to: email, ...mail }).catch(() => null)));
  }

  /** A link into the client portal. */
  appUrl(path: string = CLIENT_PATHS.dashboard): string {
    return `${this.frontendUrl()}${path.startsWith('/') ? path : `/${path}`}`;
  }

  /** Partner 1 (the case owner) and Partner 2, with first names for greetings. */
  private async coupleOf(caseDoc: any): Promise<{ p1: (MailUser & { phone?: string }) | null; p2: (MailUser & { phone?: string }) | null }> {
    const [p1, p2Account] = await Promise.all([
      this.resolveUser(caseDoc?.owner),
      this.resolveUser(caseDoc?.invitedUser),
    ]);
    let p2 = p2Account;
    if (!p2 && caseDoc?.invitedEmail && caseDoc?.invitedUser == null) {
      // Invited but not registered yet: nothing in the review stages reaches
      // here, but older callers emailed the invited address.
      const invite = caseDoc?.partnerInviteDetails || {};
      const name = [invite.firstName, invite.lastName].filter(Boolean).join(' ').trim();
      p2 = { id: '', email: String(caseDoc.invitedEmail).trim(), name: name || String(caseDoc.invitedEmail), firstName: invite.firstName };
    }
    return { p1, p2 };
  }

  private async getCaseManagerEmails(): Promise<string[]> {
    try {
      this.logger.debug('Fetching case managers from DB...');
      // Deactivated case managers (active: false) cannot sign in, so they are
      // not told about new cases. Accounts without the field count as active.
      const cms = await this.userModel
        .find({ role: 'case_manager', active: { $ne: false } }, { email: 1 })
        .lean()
        .exec() as Array<{ email?: string }>;
      this.logger.debug(`DB returned ${Array.isArray(cms) ? cms.length : 0} case manager docs`);
      const emails = (cms || [])
        .map(c => typeof c?.email === 'string' ? c.email.trim() : null)
        .filter(Boolean) as string[];

      if (emails.length === 0) {
        this.logger.warn('No case manager emails found in DB (role=case_manager). Falling back to config.');
        // fallback to config if DB empty
        const cfg = String(this.config.get('CASE_MANAGERS_EMAILS') || this.config.get('CASE_MANAGER_EMAILS') || '');
        const list = cfg.split(',').map(s => s.trim()).filter(Boolean);
        return Array.from(new Set(list));
      }

      return Array.from(new Set(emails));
    } catch (err) {
      this.logger.warn('Failed to fetch case managers from DB', err as any);
      const cfg = String(this.config.get('CASE_MANAGERS_EMAILS') || this.config.get('CASE_MANAGER_EMAILS') || '');
      const list = cfg.split(',').map(s => s.trim()).filter(Boolean);
      return Array.from(new Set(list));
    }
  }


  // -------------------------------------------------------------------------
  // Case manager emails
  //
  // The rule: while a case has no case manager, every active case manager is
  // told about it. Once a case manager is assigned, emails about that case go
  // to the assigned case manager only.
  // -------------------------------------------------------------------------

  /** Frontend address for links in emails (APP_SERVER_URL is the API, not the site). */
  private frontendUrl(): string {
    return String(this.config.get('APP_BASE_URL') || this.config.get('FRONTEND_URL') || '').replace(/\/+$/, '');
  }

  /** The case page in the portal of whoever receives the email. */
  private staffCaseUrl(caseDoc: any, role?: string): string {
    const id = caseDoc?._id ? String(caseDoc._id) : caseDoc?.id ? String(caseDoc.id) : '';
    const admin = role === 'admin' || role === 'superadmin';
    return `${this.frontendUrl()}${admin ? '/admin/cases/' : '/cm/case-manager/cases/'}${id}`;
  }

  private toMailUser(u: any): MailUser & { phone?: string } {
    const email = typeof u?.email === 'string' && u.email.trim() ? u.email.trim() : null;
    const name = [u?.firstName, u?.lastName].filter(Boolean).join(' ').trim() || email || '';
    return {
      id: String(u?._id ?? ''),
      email,
      name,
      firstName: typeof u?.firstName === 'string' ? u.firstName.trim() : undefined,
      role: u?.role,
      active: u?.active,
      phone: typeof u?.phone === 'string' && u.phone.trim() ? u.phone.trim() : undefined,
    };
  }

  /** A user from a populated document or an id. */
  private async resolveUser(ref: any): Promise<(MailUser & { phone?: string }) | null> {
    if (!ref) return null;
    try {
      if (typeof ref === 'object' && typeof ref.email === 'string') return this.toMailUser(ref);
      const id = String(ref?._id ?? ref);
      if (!Types.ObjectId.isValid(id)) return null;
      const u = await this.userModel
        .findById(id)
        .select('email firstName lastName role active phone')
        .lean()
        .exec();
      return u ? this.toMailUser(u) : null;
    } catch (err) {
      this.logger.warn('resolveUser error', err as any);
      return null;
    }
  }

  /** Partner 1 / Partner 2 display names for staff emails. */
  private async partnerNames(caseDoc: any): Promise<[string, string]> {
    const [p1, p2] = await Promise.all([
      this.resolveUser(caseDoc?.owner),
      this.resolveUser(caseDoc?.invitedUser),
    ]);
    const invite = caseDoc?.partnerInviteDetails;
    const invited = [invite?.firstName, invite?.lastName].filter(Boolean).join(' ').trim() || caseDoc?.invitedEmail;
    return [p1?.name || 'Partner 1', p2?.name || invited || 'Partner 2'];
  }

  /**
   * Who hears about a case on the case manager side.
   * - A case manager is assigned (and still active): that case manager only.
   * - Otherwise: every active case manager (CASE_MANAGER_EMAILS when the
   *   database has none). An assigned manager who was deactivated or has no
   *   email also falls back to everyone, so the case never goes unseen.
   */
  async caseManagerRecipientsFor(caseDoc: any): Promise<{ assigned: MailUser | null; recipients: MailUser[] }> {
    const ref = caseDoc?.assignedCaseManager;
    if (ref) {
      const cm = await this.resolveUser(ref);
      if (cm?.email && cm.active !== false) return { assigned: cm, recipients: [cm] };
      this.logger.warn(
        `Case ${getDisplayCaseId(caseDoc)}: the assigned case manager is inactive or has no email; emailing all case managers instead`,
      );
    }
    const emails = await this.getCaseManagerEmails();
    return {
      assigned: null,
      recipients: emails.map((email) => ({ id: '', email, name: '', role: 'case_manager' })),
    };
  }

  /**
   * The case entered Case Manager Review (both partners approved the final
   * review). No case manager yet: every case manager is asked to pick it up.
   * Assigned: only that case manager is told it is ready (or back) for review.
   */
  async sendCaseManagerIntimation(caseDoc: any, overrideRecipients?: string[]) {
    if (!caseDoc) return;
    const caseId = getDisplayCaseId(caseDoc);
    const [partner1, partner2] = await this.partnerNames(caseDoc);

    let assigned: MailUser | null = null;
    let recipients: MailUser[];
    if (overrideRecipients && overrideRecipients.length) {
      recipients = Array.from(new Set(overrideRecipients)).map((email) => ({ id: '', email, name: '' }));
    } else {
      ({ assigned, recipients } = await this.caseManagerRecipientsFor(caseDoc));
    }
    if (!recipients.length) {
      this.logger.warn(`Case ${caseId} entered Case Manager Review but there is no case manager to email`);
      return;
    }

    if (assigned) {
      const mail = buildCmCaseReadyForYourReviewEmail({
        caseId,
        partner1,
        partner2,
        caseUrl: this.staffCaseUrl(caseDoc, assigned.role),
        managerName: assigned.name || 'there',
        // returnToDraft sets this; the CM approval clears it.
        resubmitted: !!caseDoc?.cmReturnReason,
      });
      await this.sendRaw({ to: assigned.email!, ...mail }).catch(() => null);
      return;
    }

    const mail = buildCmNewCaseForReviewEmail({
      caseId,
      partner1,
      partner2,
      caseUrl: this.staffCaseUrl(caseDoc, 'case_manager'),
    });
    await Promise.all(recipients.map((r) => this.sendRaw({ to: r.email!, ...mail }).catch(() => null)));
  }

  /**
   * The case was paid for with the ceremony close, so it is High priority:
   * the assigned case manager is told, or every active case manager when the
   * case has none yet.
   */
  async sendCeremonyApproachingToCaseManagers(
    caseDoc: any,
    ceremony: { date: string; daysLeft: number | null },
  ) {
    if (!caseDoc) return;
    const caseId = getDisplayCaseId(caseDoc);
    const [partner1, partner2] = await this.partnerNames(caseDoc);
    const { recipients } = await this.caseManagerRecipientsFor(caseDoc);
    if (!recipients.length) {
      this.logger.warn(`Case ${caseId}: ceremony is close but there is no case manager to email`);
      return;
    }
    const ceremonyDate = formatEmailDate(`${ceremony.date}T12:00:00Z`) || ceremony.date;
    await Promise.all(
      recipients.map((r) =>
        this.sendRaw({
          to: r.email!,
          ...buildCmCeremonyApproachingEmail({
            caseId,
            partner1,
            partner2,
            caseUrl: this.staffCaseUrl(caseDoc, r.role),
            ceremonyDate,
            daysLeft: ceremony.daysLeft,
          }),
        }).catch(() => null),
      ),
    );
  }

  /**
   * A paid case still has no case manager after `hours` hours: every active
   * case manager and admin is told. Returns how many emails were sent.
   */
  async sendCaseStillUnassigned(caseDoc: any, hours: number): Promise<number> {
    if (!caseDoc) return 0;
    const staff = (await this.userModel
      .find(
        { role: { $in: ['case_manager', 'admin', 'superadmin'] }, active: { $ne: false } },
        { email: 1, role: 1 },
      )
      .lean()
      .exec()) as Array<{ email?: string; role?: string }>;
    const seen = new Set<string>();
    const to = staff.filter((s) => {
      const email = s.email?.trim().toLowerCase();
      if (!email || seen.has(email)) return false;
      seen.add(email);
      return true;
    });
    if (!to.length) {
      this.logger.warn(`Case ${getDisplayCaseId(caseDoc)} has no case manager, and there is no staff member to email`);
      return 0;
    }
    const caseId = getDisplayCaseId(caseDoc);
    const [partner1, partner2] = await this.partnerNames(caseDoc);
    const paidAt = formatEmailDate(caseDoc.paidAt);
    const sent = await Promise.all(
      to.map((s) =>
        this.sendRaw({
          to: s.email!.trim(),
          ...buildCaseStillUnassignedEmail({
            caseId,
            partner1,
            partner2,
            caseUrl: this.staffCaseUrl(caseDoc, s.role),
            hours,
            paidAt,
          }),
        })
          .then(() => true)
          .catch(() => false),
      ),
    );
    return sent.filter(Boolean).length;
  }

  /**
   * Someone (an admin, or another case manager) assigned the case to a case
   * manager: tell that case manager. Not sent when they assigned it to
   * themselves; the caller decides that.
   */
  async sendCaseAssignedToCaseManager(caseDoc: any, assignedBy?: any) {
    if (!caseDoc) return;
    const cm = await this.resolveUser(caseDoc.assignedCaseManager);
    if (!cm?.email || cm.active === false) return;
    const [[partner1, partner2], by] = await Promise.all([
      this.partnerNames(caseDoc),
      this.resolveUser(assignedBy),
    ]);
    const mail = buildCmCaseAssignedToYouEmail({
      caseId: getDisplayCaseId(caseDoc),
      partner1,
      partner2,
      caseUrl: this.staffCaseUrl(caseDoc, cm.role),
      managerName: cm.name || 'there',
      assignedByName: by?.name || 'An administrator',
      stageLabel: stageLabel(caseDoc.workflowStatus),
      inReview: caseDoc.workflowStatus === 'COUPLE_SUBMITTED',
    });
    await this.sendRaw({ to: cm.email, ...mail }).catch(() => null);
  }

  /**
   * Both partners submitted the pre-lawyer questionnaire and chose their
   * solicitors. Assigned case manager only; everyone when unassigned.
   */
  async sendPreLawyerCompletedToCaseManager(caseDoc: any) {
    if (!caseDoc) return;
    const caseId = getDisplayCaseId(caseDoc);
    const [[partner1, partner2], { assigned, recipients }] = await Promise.all([
      this.partnerNames(caseDoc),
      this.caseManagerRecipientsFor(caseDoc),
    ]);
    if (!recipients.length) return;
    await Promise.all(
      recipients.map((r) => {
        const mail = buildCmPreLawyerCompletedEmail({
          caseId,
          partner1,
          partner2,
          caseUrl: this.staffCaseUrl(caseDoc, r.role),
          managerName: assigned ? assigned.name : undefined,
          assigned: !!assigned,
        });
        return this.sendRaw({ to: r.email!, ...mail }).catch(() => null);
      }),
    );
  }

  /** Not sent anywhere today; kept, routed like every other case email. */
  async sendAgreementSubmittedForCase(caseDoc: any) {
    if (!caseDoc) return;
    const caseId = getDisplayCaseId(caseDoc);
    const { p1, p2 } = await this.coupleOf(caseDoc);
    // Routed like every other case-manager email (assigned case manager
    // only, everyone when unassigned).
    const cms = (await this.caseManagerRecipientsFor(caseDoc)).recipients;
    const userRecipients = Array.from(new Set([p1?.email, p2?.email].filter((x): x is string => !!x)));

    const userSubject = `Agreement Submitted – Case ${caseId}`;
    const userText = `Hello,\n\nThank you for submitting your responses to the ${BRAND} questionnaire.\n\nA draft of your prenuptial agreement has been prepared.\n\nYour Case Manager will review it and guide you through the next steps.\n\nTeam ${BRAND}`;
    const userHtml = buildEmailHtml({
      eyebrow: 'Submission Confirmed',
      heading: 'Agreement Submitted',
      icon: '📝',
      body: `Thank you for submitting your responses to the ${BRAND_HTML} questionnaire.<br/><br/>
             A draft of your prenuptial agreement has been prepared. Your Case Manager will review it and guide you through the next steps.`,
      ctaLabel: 'Go To Your Dashboard',
      ctaUrl: this.appUrl(CLIENT_PATHS.dashboard),
    });

    const adminSubject = `Agreement Submitted – Case ${caseId}`;
    await Promise.all([
      ...userRecipients.map((r) => this.sendRaw({ to: r, subject: userSubject, text: userText, html: userHtml }).catch(() => null)),
      ...cms.map((r) => {
        const link = this.staffCaseUrl(caseDoc, r.role);
        return this.sendRaw({
          to: r.email!,
          subject: adminSubject,
          text: `Case ${caseId} has been submitted and locked. View: ${link}`,
          html: buildEmailHtml({
            eyebrow: 'Case Update',
            heading: `Case ${esc(caseId)} Submitted`,
            icon: '🔒',
            body: `Case <strong>${esc(caseId)}</strong> has been submitted and is now locked for review.<br/><br/>Please sign in to review the submission and proceed with the next steps.`,
            ctaLabel: 'Open Case',
            ctaUrl: link,
          }),
        }).catch(() => null);
      }),
    ]);
  }

  /** Not sent anywhere today. */
  async sendAgreementDocumentLink(caseDoc: any, link: string, overrideRecipients?: string[]) {
    if (!caseDoc) return;
    const caseId = getDisplayCaseId(caseDoc);
    const { p1, p2 } = await this.coupleOf(caseDoc);
    const recipients = overrideRecipients && overrideRecipients.length
      ? Array.from(new Set(overrideRecipients))
      : Array.from(new Set([p1?.email, p2?.email].filter((x): x is string => !!x)));
    if (!recipients.length) return;
    const subject = `Your Draft Agreement Is Ready – Case ${caseId}`;
    const text = `Your draft prenuptial agreement for Case ${caseId} is ready. View the document here: ${link}\n\nTeam ${BRAND}`;
    const html = buildEmailHtml({
      eyebrow: 'Document Ready',
      heading: 'Your Draft Agreement Is Ready',
      icon: '📄',
      body: `Your draft prenuptial agreement for <strong>Case ${esc(caseId)}</strong> has been prepared and is available for your review.<br/><br/>Click the button below to view and download your document.`,
      ctaLabel: 'View Your Draft Agreement',
      ctaUrl: link,
      footerNote: 'Please review the document carefully and contact your Case Manager if you have any questions.',
    });
    await Promise.all(recipients.map((r) => this.sendRaw({ to: r, subject, text, html }).catch(() => null)));
  }

  /** EM-008: a case manager was assigned to the case. Sent to each partner. */
  async sendCaseAssignedNotification(caseDoc: any, manager: { name?: string; email?: string | null; phone?: string | null }) {
    if (!caseDoc) return;
    const caseId = getDisplayCaseId(caseDoc);
    const { p1, p2 } = await this.coupleOf(caseDoc);
    const people = [p1, p2].filter((u): u is MailUser => !!u?.email);
    const seen = new Set<string>();
    await Promise.all(
      people
        .filter((u) => !seen.has(u.email!) && !!seen.add(u.email!))
        .map((u) => {
          const mail = buildCoupleCaseManagerAssignedEmail({
            firstName: u.firstName,
            caseId,
            managerName: manager.name || 'Your Case Manager',
            managerEmail: manager.email,
            managerPhone: manager.phone,
            dashboardUrl: this.appUrl(CLIENT_PATHS.dashboard),
          });
          return this.sendRaw({ to: u.email!, ...mail }).catch(() => null);
        }),
    );
  }

  /**
   * Older flow: a case manager assigned both lawyers (assignLawyers). Each
   * partner is told about their own lawyer.
   */
  async sendLawyerAssignedNotification(caseDoc: any, p1Lawyer: any, p2Lawyer: any) {
    if (!caseDoc) return;
    const caseId = getDisplayCaseId(caseDoc);
    const { p1, p2 } = await this.coupleOf(caseDoc);
    const sends: Promise<unknown>[] = [];
    const send = (u: MailUser | null, lawyer: any) => {
      if (!u?.email || !lawyer) return;
      const mail = buildLawyerAssignedByCaseManagerEmail({
        firstName: u.firstName,
        caseId,
        lawyerName: lawyer.name || 'Your lawyer',
        priceText: lawyer.priceText,
        dashboardUrl: this.appUrl(CLIENT_PATHS.dashboard),
      });
      sends.push(this.sendRaw({ to: u.email, ...mail }).catch(() => null));
    };
    send(p1, p1Lawyer);
    if (p2?.email !== p1?.email) send(p2, p2Lawyer);
    await Promise.all(sends);
  }

  /** The case manager who receives the copy of their own decision. */
  private async caseManagerCopyRecipient(caseDoc: any, actorId?: any): Promise<MailUser | null> {
    const { assigned } = caseDoc?.assignedCaseManager
      ? await this.caseManagerRecipientsFor(caseDoc)
      : { assigned: null };
    if (assigned?.email) return assigned;
    const actor = await this.resolveUser(actorId);
    return actor?.email && actor.active !== false ? actor : null;
  }

  /**
   * The case manager asks both partners to confirm their information. A reply
   * goes to the case manager, who files it as that partner's confirmation
   * document. Says who was emailed and who could not be, so the case manager
   * knows when an email did not go.
   */
  async sendCoupleConfirmationRequest(
    caseDoc: any,
    opts?: { message?: string | null; actorId?: any },
  ): Promise<{ sent: string[]; failed: string[] }> {
    const result = { sent: [] as string[], failed: [] as string[] };
    if (!caseDoc) return result;
    const caseId = getDisplayCaseId(caseDoc);
    const { p1, p2 } = await this.coupleOf(caseDoc);
    const cm = await this.caseManagerCopyRecipient(caseDoc, opts?.actorId);
    // An account without a name is named by its email address: say "Your
    // Case Manager" then, not the address.
    const managerName = cm?.name && !cm.name.includes('@') ? cm.name : null;
    const dashboardUrl = this.appUrl(CLIENT_PATHS.dashboard);

    const people: MailUser[] = [];
    for (const u of [p1, p2]) {
      if (u?.email && !people.some((x) => x.email === u.email)) people.push(u);
    }
    await Promise.all(
      people.map(async (u) => {
        const mail = buildCoupleConfirmationRequestEmail({
          firstName: u.firstName,
          caseId,
          managerName,
          message: opts?.message,
          dashboardUrl,
        });
        try {
          await this.sendRaw({ to: u.email!, ...mail, replyTo: cm?.email || undefined });
          result.sent.push(u.email!);
        } catch {
          result.failed.push(u.email!);
        }
      }),
    );
    return result;
  }

  /**
   * The case manager returned the case to the couple for corrections. Each
   * partner is sent only the note written for them (`notes.p1` for Partner
   * 1, `notes.p2` for Partner 2). The case manager gets a copy with both.
   */
  async sendCaseReturnedToDraft(caseDoc: any, notes: { p1?: string; p2?: string }, actorId?: any) {
    if (!caseDoc) return;
    const caseId = getDisplayCaseId(caseDoc);
    const { p1, p2 } = await this.coupleOf(caseDoc);
    const dashboardUrl = this.appUrl(CLIENT_PATHS.dashboard);

    const sends: Promise<unknown>[] = [];
    if (p1?.email) {
      const mail = buildCaseReturnedForCorrectionsEmail({ firstName: p1.firstName, caseId, note: notes.p1, dashboardUrl });
      sends.push(this.sendRaw({ to: p1.email, ...mail }).catch(() => null));
    }
    if (p2?.email && p2.email !== p1?.email) {
      const mail = buildCaseReturnedForCorrectionsEmail({ firstName: p2.firstName, caseId, note: notes.p2, dashboardUrl });
      sends.push(this.sendRaw({ to: p2.email, ...mail }).catch(() => null));
    }

    const cm = await this.caseManagerCopyRecipient(caseDoc, actorId);
    if (cm?.email) {
      const [partner1, partner2] = await this.partnerNames(caseDoc);
      const mail = buildCmReturnedForCorrectionsEmail({
        caseId,
        partner1,
        partner2,
        caseUrl: this.staffCaseUrl(caseDoc, cm.role),
        managerName: cm.name || 'there',
        p1Note: notes.p1,
        p2Note: notes.p2,
      });
      sends.push(this.sendRaw({ to: cm.email, ...mail }).catch(() => null));
    }
    await Promise.all(sends);
  }

  /**
   * EM-009: the case passed Case Manager review. Each partner is asked to
   * complete the pre-lawyer questionnaire and then choose their lawyer; the
   * case manager gets a copy.
   */
  async sendCaseApproved(caseDoc: any, opts?: { comments?: string | null; actorId?: any }) {
    if (!caseDoc) return;
    const caseId = getDisplayCaseId(caseDoc);
    const { p1, p2 } = await this.coupleOf(caseDoc);
    const preLawyerUrl = this.appUrl(CLIENT_PATHS.preLawyerQuestionnaire);

    const sends: Promise<unknown>[] = [];
    for (const u of [p1, p2]) {
      if (!u?.email || (u === p2 && p2?.email === p1?.email)) continue;
      // The case manager's comments are internal: only their own copy shows them.
      const mail = buildCaseApprovedByCaseManagerEmail({ firstName: u.firstName, caseId, preLawyerUrl });
      sends.push(this.sendRaw({ to: u.email, ...mail }).catch(() => null));
    }

    const cm = await this.caseManagerCopyRecipient(caseDoc, opts?.actorId);
    if (cm?.email) {
      const [partner1, partner2] = await this.partnerNames(caseDoc);
      const mail = buildCmApprovedConfirmationEmail({
        caseId,
        partner1,
        partner2,
        caseUrl: this.staffCaseUrl(caseDoc, cm.role),
        managerName: cm.name || 'there',
        comments: opts?.comments,
      });
      sends.push(this.sendRaw({ to: cm.email, ...mail }).catch(() => null));
    }
    await Promise.all(sends);
  }
}
