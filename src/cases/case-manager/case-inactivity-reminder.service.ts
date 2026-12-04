import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Case, CaseWorkflowStatus } from '../schemas/case.schema';
import { MailService, CLIENT_PATHS } from '../../mail/mail.service';
import { InactiveCaseRow } from '../../mail/templates/couple.templates';
import { formatEmailDate } from '../../mail/templates/template-utils';
import { WORKFLOW_STATUS_LABELS } from '../../tracking/labels';
import { getDisplayCaseId } from '../../utils/case-number.util';

const DAY_MS = 86_400_000;

/** Stages where the couple (not staff, not a lawyer) has the next move. */
const COUPLE_STAGES = [
  CaseWorkflowStatus.NOT_PAID,
  CaseWorkflowStatus.DRAFT,
  CaseWorkflowStatus.CM_APPROVED,
  CaseWorkflowStatus.PRE_LAWYER_PENDING,
];

interface Reminder {
  user: any;
  nextStep: string;
  path: string;
}

/**
 * "Case remains incomplete after inactivity" (testers' email sheet).
 *
 * Once a day, a case in a stage where the couple has the next move and with
 * no activity (its updatedAt) for INACTIVITY_REMINDER_DAYS (default 7) gets a
 * reminder to the partner(s) who need to act, and the admins get one report
 * of the cases reminded. A case is reminded at most INACTIVITY_REMINDER_MAX
 * times (default 3) in a row, once every INACTIVITY_REMINDER_DAYS; any
 * activity starts the count again.
 *
 * Off unless INACTIVITY_REMINDERS_ENABLED=true, so that switching it on does
 * not email every old, quiet case on the day it is deployed by surprise.
 * Runs at INACTIVITY_REMINDER_HOUR (UK time, default 9). Each case is
 * claimed atomically before it is emailed, so two app instances never send
 * the same reminder twice.
 */
@Injectable()
export class CaseInactivityReminderService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CaseInactivityReminderService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @InjectModel(Case.name) private readonly caseModel: Model<any>,
    private readonly mailService: MailService,
  ) {}

  get enabled(): boolean {
    return String(process.env.INACTIVITY_REMINDERS_ENABLED || '').toLowerCase() === 'true';
  }

  get afterDays(): number {
    const n = Number(process.env.INACTIVITY_REMINDER_DAYS ?? 7);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 7;
  }

  get maxReminders(): number {
    const n = Number(process.env.INACTIVITY_REMINDER_MAX ?? 3);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 3;
  }

  get runHour(): number {
    const n = Number(process.env.INACTIVITY_REMINDER_HOUR ?? 9);
    return Number.isFinite(n) && n >= 0 && n <= 23 ? Math.floor(n) : 9;
  }

  onModuleInit() {
    if (!this.enabled) return;
    this.logger.log(
      `Inactivity reminders on: after ${this.afterDays} days, at most ${this.maxReminders} in a row, daily at ${this.runHour}:00 UK time`,
    );
    // Checked hourly; only the configured hour does anything.
    this.timer = setInterval(() => void this.tick(), 60 * 60 * 1000);
    this.timer.unref();
    setTimeout(() => void this.tick(), 60_000).unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick() {
    const hour = Number(
      new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone: 'Europe/London' }).format(new Date()),
    );
    if (hour !== this.runHour) return;
    await this.sendDue();
  }

  /**
   * Remind every due case and send the admins one report. Returns what was
   * sent (used by tests).
   */
  async sendDue(now = new Date()): Promise<InactiveCaseRow[]> {
    const cutoff = new Date(now.getTime() - this.afterDays * DAY_MS);
    const rows: InactiveCaseRow[] = [];
    try {
      const due = await this.caseModel
        .find({
          workflowStatus: { $in: COUPLE_STAGES },
          abandonedAt: null,
          updatedAt: { $lte: cutoff },
          $or: [{ inactivityReminderSentAt: null }, { inactivityReminderSentAt: { $lte: cutoff } }],
        })
        .populate('owner invitedUser', 'email firstName lastName active')
        .lean()
        .exec();

      for (const c of due as any[]) {
        const row = await this.remindOne(c, now);
        if (row) rows.push(row);
      }
      if (rows.length) {
        await this.mailService.sendInactiveCasesReport(rows, this.afterDays);
        this.logger.log(`Sent inactivity reminders for ${rows.length} case(s)`);
      }
    } catch (err: any) {
      this.logger.error(`Inactivity reminders failed: ${err?.message || err}`);
    }
    return rows;
  }

  private async remindOne(c: any, now: Date): Promise<InactiveCaseRow | null> {
    const lastActivity: Date = c.updatedAt;
    const sentAt: Date | null = c.inactivityReminderSentAt ?? null;
    // Activity since the last reminder starts the count again.
    const previous = sentAt && sentAt < lastActivity ? 0 : Number(c.inactivityReminderCount || 0);
    if (previous >= this.maxReminders) return null;

    const reminders = this.remindersFor(c);
    if (!reminders.length) return null;

    // Claim the case. updatedAt is left alone: it is the activity clock.
    const claimed = await this.caseModel.updateOne(
      { _id: c._id, inactivityReminderSentAt: sentAt },
      { $set: { inactivityReminderSentAt: now, inactivityReminderCount: previous + 1 } },
      { timestamps: false },
    );
    if (!claimed.modifiedCount) return null;

    const caseId = getDisplayCaseId(c);
    const daysInactive = Math.floor((now.getTime() - new Date(lastActivity).getTime()) / DAY_MS);
    await Promise.all(
      reminders.map((r) =>
        this.mailService
          .sendInactivityReminder(r.user.email, {
            firstName: r.user.firstName,
            caseId,
            daysInactive,
            nextStep: r.nextStep,
            path: r.path,
          })
          .catch(() => null),
      ),
    );

    const name = (u: any) => [u?.firstName, u?.lastName].filter(Boolean).join(' ').trim() || u?.email || '';
    return {
      caseId,
      partners: [name(c.owner), name(c.invitedUser)].filter(Boolean).join(' & ') || 'Unknown',
      stage: WORKFLOW_STATUS_LABELS[c.workflowStatus] || c.workflowStatus,
      lastActivity: formatEmailDate(lastActivity),
      daysInactive,
      remindersSent: previous + 1,
      reminderLimitReached: previous + 1 >= this.maxReminders,
      url: `${String(process.env.APP_BASE_URL || process.env.FRONTEND_URL || '').replace(/\/+$/, '')}/admin/cases/${c._id}`,
    };
  }

  /** Who has the next move, and what it is. */
  private remindersFor(c: any): Reminder[] {
    const p1 = c.owner && typeof c.owner === 'object' && c.owner.email ? c.owner : null;
    const p2 = c.invitedUser && typeof c.invitedUser === 'object' && c.invitedUser.email ? c.invitedUser : null;
    const out: Reminder[] = [];
    const add = (u: any, nextStep: string, path: string = CLIENT_PATHS.dashboard) => {
      if (u?.email && u.active !== false) out.push({ user: u, nextStep, path });
    };

    switch (c.workflowStatus) {
      case CaseWorkflowStatus.NOT_PAID:
        add(p1, 'Choose your service and complete your payment to begin your prenuptial agreement.');
        break;

      case CaseWorkflowStatus.DRAFT: {
        if (!p2) {
          add(
            p1,
            c.invitedEmail
              ? 'Your partner has not accepted your invitation yet. You can resend it from your dashboard, and carry on with your own questionnaire sections meanwhile.'
              : 'Invite your partner and complete your questionnaire sections.',
          );
          break;
        }
        const joint = c.status?.jointInformation || {};
        const holder = joint.submittedBy ? String(joint.submittedBy) : null;
        const isP1 = (id: string | null) => !!id && String(c.owner?._id ?? c.owner) === id;
        if (joint.submitted && !joint.locked && holder) {
          // Waiting on the partner who has to review.
          add(
            isP1(holder) ? p2 : p1,
            'Your partner has sent you your agreement information. Please review it and approve it, or make changes.',
            CLIENT_PATHS.finalReview,
          );
        } else if (!joint.submitted && holder) {
          // "Make Changes": the partner holding the information finishes it.
          add(
            isP1(holder) ? p1 : p2,
            'Finish your changes and send the information back to your partner for review, with a note explaining what you changed.',
            CLIENT_PATHS.finalReview,
          );
        } else {
          add(p1, 'Complete your questionnaire sections, then send them to your partner for review.');
          add(p2, 'Complete your questionnaire sections so that you can review your agreement together.');
        }
        break;
      }

      case CaseWorkflowStatus.CM_APPROVED:
      case CaseWorkflowStatus.PRE_LAWYER_PENDING: {
        const step = (q: any) => {
          if (!q?.submitted && !q?.selectedLawyer) {
            return {
              text: 'Complete your pre-lawyer questionnaire and then select your independent lawyer.',
              path: CLIENT_PATHS.preLawyerQuestionnaire,
            };
          }
          if (!q?.submitted) {
            return { text: 'Complete your pre-lawyer questionnaire.', path: CLIENT_PATHS.preLawyerQuestionnaire };
          }
          if (!q?.selectedLawyer) {
            return { text: 'Select your independent lawyer.', path: CLIENT_PATHS.lawyerSelection };
          }
          return null;
        };
        const s1 = step(c.preQuestionnaireUser1);
        const s2 = step(c.preQuestionnaireUser2);
        if (s1) add(p1, s1.text, s1.path);
        if (s2) add(p2, s2.text, s2.path);
        break;
      }
    }
    return out;
  }
}
