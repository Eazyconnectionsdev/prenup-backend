import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Case, CaseWorkflowStatus } from '../schemas/case.schema';
import { MailService } from '../../mail/mail.service';

const HOUR_MS = 3_600_000;

/** Closed or set-aside cases never need a case manager. */
const CLOSED = [
  CaseWorkflowStatus.CANCELLED,
  CaseWorkflowStatus.COMPLETED,
  CaseWorkflowStatus.ARCHIVED,
];

/**
 * "If a case has not been assigned to a case manager for more than 3 hours,
 * email the case managers and the admins."
 *
 * Every 15 minutes: a paid case (its paidAt) with no case manager for
 * UNASSIGNED_ALERT_HOURS (default 3) sends one email to every active case
 * manager and admin. Each case is alerted once, claimed atomically first so
 * two app instances never both send it.
 *
 * Only cases paid in the last UNASSIGNED_ALERT_LOOKBACK_DAYS (default 7) are
 * looked at, so old test cases are not all alerted on the day this ships.
 * On unless UNASSIGNED_ALERTS_ENABLED=false.
 */
@Injectable()
export class UnassignedCaseAlertService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(UnassignedCaseAlertService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @InjectModel(Case.name) private readonly caseModel: Model<any>,
    private readonly mailService: MailService,
  ) {}

  get enabled(): boolean {
    return String(process.env.UNASSIGNED_ALERTS_ENABLED ?? 'true').toLowerCase() !== 'false';
  }

  get afterHours(): number {
    const n = Number(process.env.UNASSIGNED_ALERT_HOURS ?? 3);
    return Number.isFinite(n) && n > 0 ? n : 3;
  }

  get lookbackDays(): number {
    const n = Number(process.env.UNASSIGNED_ALERT_LOOKBACK_DAYS ?? 7);
    return Number.isFinite(n) && n >= 1 ? n : 7;
  }

  onModuleInit() {
    if (!this.enabled) return;
    this.logger.log(`Unassigned case alerts on: after ${this.afterHours} hours without a case manager`);
    this.timer = setInterval(() => void this.sendDue(), 15 * 60 * 1000);
    this.timer.unref();
    setTimeout(() => void this.sendDue(), 60_000).unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Alert every due case once. Returns the ids alerted (used by tests). */
  async sendDue(now = new Date()): Promise<string[]> {
    const cutoff = new Date(now.getTime() - this.afterHours * HOUR_MS);
    const since = new Date(now.getTime() - this.lookbackDays * 24 * HOUR_MS);
    const alerted: string[] = [];
    try {
      const due = await this.caseModel
        .find({
          paymentCompleted: true,
          assignedCaseManager: null,
          unassignedAlertSentAt: null,
          abandonedAt: null,
          workflowStatus: { $nin: CLOSED },
          paidAt: { $lte: cutoff, $gte: since },
        })
        .select('_id')
        .lean()
        .exec();
      for (const { _id } of due as any[]) {
        // Claimed before it is sent: still unassigned, and nobody else sent it.
        const c = await this.caseModel
          .findOneAndUpdate(
            { _id, assignedCaseManager: null, unassignedAlertSentAt: null },
            { $set: { unassignedAlertSentAt: now } },
            { new: true },
          )
          .lean()
          .exec();
        if (!c) continue;
        const sent = await this.mailService.sendCaseStillUnassigned(c, this.afterHours);
        if (!sent) {
          // Nobody could be emailed: try again on the next run.
          await this.caseModel.updateOne({ _id, unassignedAlertSentAt: now }, { $set: { unassignedAlertSentAt: null } }).exec();
          continue;
        }
        alerted.push(String(_id));
      }
      if (alerted.length) this.logger.log(`Alerted staff about ${alerted.length} case(s) with no case manager`);
    } catch (err: any) {
      this.logger.error(`Unassigned case alerts failed: ${err?.message || err}`);
    }
    return alerted;
  }
}
