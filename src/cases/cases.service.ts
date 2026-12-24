// src/cases/cases.service.ts
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ForbiddenException,
  OnModuleInit,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import crypto from 'crypto';
import { Error as MongooseError, Model, Types } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AUDIT_EVENT } from '../common/audit-log/events/audit.event';
import {
  NOTIFICATION_EVENT,
  NotificationEvent,
} from '../notifications/events/notification.event';
import { NotificationType } from '../notifications/enum/notification-type.enum';
import {
  AuditAction,
  AuditModule as AuditModuleName,
} from '../common/audit-log/enum/audit-action.enum';
import {
  Case,
  CaseDocument,
  SectionStatus,
  PreQuestionnaire,
  Approval,
  CaseWorkflowStatus,
  PaymentStatus,
  PartnerReviewStatus,
  MutualApprovalStatus,
  ReviewTimelineEntry,
  CASE_PRIORITIES,
} from './schemas/case.schema';

import { Lawyer, LawyerDocument } from './schemas/lawyer.schema';
import { CaseBackup, CaseBackupDocument } from './schemas/case_backup.schema';
import { Counter, CounterDocument } from '../common/schemas/counter.schema';
import { User, UserDocument } from '../users/schemas/user.schema';
import {
  CaseAuditLog,
  CaseAuditLogDocument,
} from './schemas/case_audit_logs.schema';
import {
  PartnerInviteStatus,
  PartnerLinkConflictOutcome,
} from './schemas/partner_invite.schema';
import { MailService, CLIENT_PATHS } from '../mail/mail.service';
import { formatEmailDate } from '../mail/templates/template-utils';
import { InvitePartnerDto } from '../cases/dto/Invite-partner.dto';
import { PartnerInviteService } from './partner-invite.service';
import { AgreementService } from '../agreement/agreement.service';
import { generateCaseNumber } from '../utils/case-number.util';
import {
  canViewCase,
  caseLawyerIds,
  isStaffRole,
  redactPreQuestionnaires,
  visiblePreQuestionnaireSides,
} from './case-access.util';
import { LAWYER_CHOICE_FINAL, SAME_FIRM_FOR_COUPLE, assertDifferentFirm } from './lawyer-firm';
import { assertCmMayAct, assertNotAnotherCasesManager } from './case-manager/cm-action.guard';
import {
  assertNoOtherPaidCase,
  claimInitialPayment,
  establishCaseRoles,
  otherPersonOf,
  releasePaymentClaim,
  setAsideDuplicateDrafts,
} from './case-roles';
import { buildCaseStageStatus } from './case-stage-status';
import { applyCeremonyTiming, ceremonyTimingStatus, CEREMONY_BLOCKED_MESSAGE } from './ceremony-timing';
import { applyPaymentPriority } from './ceremony-priority';
import { assertQuestionnaireShape } from './questionnaire-shape';
import {
  PAYMENT_CURRENCY,
  chosenAgreementType,
  formatGbp,
  isPayableAgreementType,
  priceFor,
} from './service-pricing';

// Deliberately vague: it must not reveal whether the address has an account
// or who it is linked to.
const CANNOT_INVITE_MESSAGE =
  "This email address can't be invited to your case. Please check the address or contact support.";

// The free-text actions the older case_audit_logs helper was called with, and
// the audit action each one stands for.
const LEGACY_AUDIT_ACTIONS: Record<string, AuditAction> = {
  CASE_SET_ASIDE: AuditAction.ARCHIVED,
  PARTNER_LINKED: AuditAction.INVITE_ACCEPTED,
  PARTNER_LINK_CONFLICT: AuditAction.OTHER,
  PARTNER_REMOVED: AuditAction.UPDATED,
  PARTNER_ACCOUNT_DELETED: AuditAction.DELETED,
  CASE_RETURNED_TO_DRAFT: AuditAction.DRAFT_RETURNED,
};

const OWN_INVITATION_MESSAGE =
  "You can't accept your own invitation. This invitation is for your partner: sign out and let them open the link and create their own account.";

/** A populated or bare reference as an id string. */
const idString = (ref: any) => String(ref?._id ?? ref ?? '');

@Injectable()
export class CasesService {
  private DUMMY_AGREEMENT_DRIVE_LINK = 'https://drive.google.com/file/d/FAKE_GOOGLE_DRIVE_ID/view';
  constructor(
    @InjectModel(Case.name) private caseModel: Model<CaseDocument>,
    @InjectModel(Lawyer.name) private lawyerModel: Model<LawyerDocument>,
    private config: ConfigService,
    private mailService: MailService,
    @InjectModel(CaseBackup.name) private questionnaireBackupModel: Model<CaseBackupDocument>,
    @InjectModel(Counter.name) private counterModel: Model<CounterDocument>,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(CaseAuditLog.name) private auditLogModel: Model<CaseAuditLogDocument>,
    private partnerInvites: PartnerInviteService,
    private readonly eventEmitter: EventEmitter2,
    private readonly agreementService: AgreementService,
  ) { }

  /**
   * One line in the case's audit trail (the audit_logs collection, read by
   * the Audit tab). Emitted as an event, so a failure to write it can never
   * fail the action that was audited.
   */
  private recordAudit(entry: {
    caseId: Types.ObjectId | string;
    userId: Types.ObjectId | string;
    action: AuditAction;
    module?: string;
    entityType?: string;
    entityId?: Types.ObjectId | string;
    userRole?: string;
    stage?: string;
    notes?: string;
    changedFields?: Record<string, { old: any; new: any }>;
  }) {
    if (!entry.caseId || !entry.userId) return;
    this.eventEmitter.emit(AUDIT_EVENT, {
      module: entry.module ?? AuditModuleName.CASE,
      entityType: entry.entityType ?? 'Case',
      entityId: entry.entityId ?? entry.caseId,
      caseId: entry.caseId,
      action: entry.action,
      userId: entry.userId,
      userRole: entry.userRole,
      stage: entry.stage,
      notes: entry.notes,
      changedFields: entry.changedFields,
    });
  }

  /**
   * Tells the other partner, in the header bell, what this partner just did
   * in the handshake. Emitted as an event, like the audit trail, so it can
   * never fail the action itself.
   */
  private async notifyOtherPartner(
    c: CaseDocument,
    actorId: string,
    type: NotificationType,
    note?: string | null,
  ) {
    try {
      const isOwner = c.owner?.toString() === actorId.toString();
      const recipient = isOwner ? c.invitedUser : c.owner;
      if (!recipient) return;

      const actor = await this.userModel
        .findById(actorId)
        .select('firstName lastName')
        .lean()
        .exec();

      const event: NotificationEvent = {
        type,
        recipientId: recipient.toString(),
        caseId: c._id.toString(),
        actorId: actorId.toString(),
        actorName: (actor as any)?.firstName || 'Your partner',
        note: note ?? null,
      };
      this.eventEmitter.emit(NOTIFICATION_EVENT, event);
    } catch (err) {
      console.error(`Failed to notify partner (${type}) on case ${c._id}`, err);
    }
  }
  /**
   * A partner's account history, written to the case trail when they first
   * join the case: when they registered and, if done yet, when their email
   * was verified. Both come before Partner 1 has a case, so this is the first
   * place they can be recorded (the entries carry the real dates).
   */
  private async recordAccountHistory(
    caseId: Types.ObjectId | string,
    userId: Types.ObjectId | string,
    side: 'Partner 1' | 'Partner 2',
  ) {
    try {
      const u: any = await this.userModel
        .findById(userId)
        .select('firstName lastName email createdAt emailVerified emailVerifiedAt')
        .lean();
      if (!u) return;
      const name = [u.firstName, u.lastName].filter(Boolean).join(' ').trim() || u.email;
      const base = {
        caseId,
        userId,
        module: AuditModuleName.AUTH,
        entityType: 'User',
        entityId: u._id,
        stage: 'Account',
      };
      this.recordAudit({
        ...base,
        action: AuditAction.REGISTERED,
        notes: `${side} registered: ${name} (${u.email})${u.createdAt ? ` on ${formatEmailDate(u.createdAt)}` : ''}`,
      });
      if (u.emailVerified) {
        this.recordAudit({
          ...base,
          action: AuditAction.EMAIL_VERIFIED,
          notes: `${side} email verified: ${u.email}${u.emailVerifiedAt ? ` on ${formatEmailDate(u.emailVerifiedAt)}` : ''}`,
        });
      }
    } catch {
      // Only history; never stops the case being created or joined.
    }
  }

  /**
   * A client verified their email after joining a case (an invited partner
   * who changed the address): recorded on that case's trail.
   */
  async recordEmailVerified(userId: string) {
    try {
      const u: any = await this.userModel.findById(userId).select('email inviteCaseId').lean();
      if (!u?.inviteCaseId) return;
      const c: any = await this.caseModel.findById(u.inviteCaseId).select('owner invitedUser').lean();
      if (!c) return;
      const side =
        String(c.owner) === String(userId) ? 'Partner 1' : String(c.invitedUser) === String(userId) ? 'Partner 2' : null;
      if (!side) return;
      this.recordAudit({
        caseId: c._id,
        userId,
        action: AuditAction.EMAIL_VERIFIED,
        module: AuditModuleName.AUTH,
        entityType: 'User',
        entityId: u._id,
        stage: 'Account',
        notes: `${side} email verified: ${u.email}`,
      });
    } catch {
      // Only history.
    }
  }

  private isPrivilegedRole(role?: string): boolean {
    return role === 'superadmin' || role === 'admin' || role === 'case_manager';
  }

  // Who may read a case: staff, its owner and partner, and the lawyers assigned
  // to it. Works on a populated or an unpopulated case.
  async assertCanViewCase(
    c: { owner?: any; invitedUser?: any; assignedLawyerP1?: any; assignedLawyerP2?: any },
    actor: { id?: any; _id?: any; role?: string },
  ): Promise<void> {
    const allowed = await canViewCase({ user: this.userModel, lawyer: this.lawyerModel }, c, actor);
    if (!allowed) throw new ForbiddenException('Forbidden');
  }

  /**
   * A case as this person may receive it: the pre-lawyer questionnaire
   * answers they may not read are removed (see visiblePreQuestionnaireSides).
   * Takes a document or a plain object; returns a plain object.
   */
  async forViewer(c: any, actor: { id?: any; _id?: any; role?: string }): Promise<any> {
    if (!c) return c;
    const doc = typeof c.toObject === 'function' ? c.toObject() : c;
    const sides = await visiblePreQuestionnaireSides(
      { user: this.userModel, lawyer: this.lawyerModel },
      doc,
      actor,
    );
    return redactPreQuestionnaires(doc, sides, actor.role);
  }

  private readonly STEP_MAP = {
    'personal-information': {
      section: 'myInformation',
      field: 'personalInformation',
    },

    'legal-declaration': {
      section: 'myInformation',
      field: 'legalDeclaration',
    },

    'family-and-dependents': {
      section: 'myInformation',
      field: 'familyAndDependents',
    },

    'individual-assets': {
      section: 'myInformation',
      field: 'individualAssets',
    },

    'income-and-revenue': {
      section: 'myInformation',
      field: 'incomeAndRevenue',
    },

    'liabilities-and-debts': {
      section: 'myInformation',
      field: 'liabilitiesAndDebts',
    },

    'partner-personal-information': {
      section: 'partnerInformation',
      field: 'personalInformation',
    },

    'partner-legal-declaration': {
      section: 'partnerInformation',
      field: 'legalDeclaration',
    },

    'partner-family-and-dependents': {
      section: 'partnerInformation',
      field: 'familyAndDependents',
    },

    'partner-individual-assets': {
      section: 'partnerInformation',
      field: 'individualAssets',
    },

    'partner-income-and-revenue': {
      section: 'partnerInformation',
      field: 'incomeAndRevenue',
    },

    'partner-liabilities-and-debts': {
      section: 'partnerInformation',
      field: 'liabilitiesAndDebts',
    },

    'joint-assets': {
      section: 'jointInformation',
      field: 'jointAssets',
    },

    'joint-income-and-revenue': {
      section: 'jointInformation',
      field: 'jointIncomeAndRevenue',
    },

    'joint-liabilities-and-debts': {
      section: 'jointInformation',
      field: 'jointLiabilitiesAndDebts',
    },

    'matrimonial-agreement': {
      section: 'jointInformation',
      field: 'matrimonialAgreement',
    },

    'solicitor-details': {
      section: 'independentLegalAdvice',
      field: 'solicitorDetails',
    },

    'lawyer-questionnaire': {
      section: 'independentLegalAdvice',
      field: 'lawyerQuestionnaire',
    },

    'review-and-sign': {
      section: 'independentLegalAdvice',
      field: 'reviewAndSign',
    },
  };

  private defaultSectionStatus(): SectionStatus {
    return {
      submitted: false,
      submittedBy: null,
      submittedAt: null,
      locked: false,
      lockedBy: null,
      lockedAt: null,
      unlockedBy: null,
      unlockedAt: null,
    } as SectionStatus;
  }
  private ensureSectionStatus(c: CaseDocument, section: string): SectionStatus {
    c.status = c.status || {};

    const statusAny = c.status as any;

    if (!statusAny[section]) {
      statusAny[section] = this.defaultSectionStatus();
    }

    return statusAny[section] as SectionStatus;
  }
  private makeEmptyPreQuestionnaire(): PreQuestionnaire {
    return {
      answers: [],
      responses: {},
      selectedLawyer: null,
      submitted: false,
      submittedBy: null,
      submittedAt: null,
      locked: false,
      lockedBy: null,
      lockedAt: null,
    } as PreQuestionnaire;
  }
  private hasData(value: unknown): boolean {
    if (!value || typeof value !== 'object') return false;

    // Typed sub-schemas (the matrimonial agreement) arrive as mongoose
    // subdocuments, whose own enumerable properties are internals
    const plain =
      typeof (value as any).toObject === 'function'
        ? (value as any).toObject()
        : value;

    return Object.keys(plain).length > 0;
  }

  // Joint section is awaiting the partner's approval: submitted via its last form
  // (older cases may have `submitted` set by the first joint form only)
  private isJointReviewPending(c: CaseDocument): boolean {
    const status = c.status?.jointInformation;
    return (
      !!status?.submitted &&
      !status.locked &&
      (this.hasData((c as any).jointInformation?.matrimonialAgreement) ||
        // cases created before the matrimonial agreement form existed
        this.hasData((c as any).jointInformation?.jointLiabilitiesAndDebts))
    );
  }

  public areAllSectionsSubmitted(c: CaseDocument): boolean {
    return !!(
      c.status?.myInformation?.submitted &&
      c.status?.partnerInformation?.submitted &&
      c.status?.jointInformation?.submitted &&
      c.status?.independentLegalAdvice?.submitted
    );
  }

  // Issues a new Case ID. Only reached through startCase: registering an
  // account, inviting a partner and joining as a partner never get here.
  async create(
    ownerId: string,
    title?: string,
    id?: Types.ObjectId,
  ): Promise<CaseDocument> {
    const caseNumber = await generateCaseNumber(this.counterModel);

    const c = new this.caseModel({
      ...(id ? { _id: id } : {}),

      title: title || 'Untitled case',

      owner: new Types.ObjectId(ownerId),

      workflowStatus: CaseWorkflowStatus.NOT_PAID,

      paymentCompleted: false,

      caseNumber,
    });

    return c.save();
  }

  // A case that was given up (or cancelled) no longer counts as the user's
  // current matter. It and its Case ID stay on record.
  private isSetAside(c: Pick<Case, 'workflowStatus' | 'abandonedAt'>): boolean {
    return (
      !!c.abandonedAt || c.workflowStatus === CaseWorkflowStatus.CANCELLED
    );
  }

  // Starts a new legal matter for the signed-in client and issues its Case ID.
  // Idempotent: a client with a current case gets that one back, so a retry
  // or a double click can never produce a second Case ID.
  async startCase(userIdIn: string, title?: string): Promise<CaseDocument> {
    // Callers may hand over an ObjectId (req.user.id is one); every comparison
    // below is against strings, so normalise once.
    const userId = String(userIdIn);
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid user id');
    }
    const user = await this.userModel.findById(userId);
    if (!user) throw new NotFoundException('User not found');
    if (user.role !== 'end_user') {
      throw new ForbiddenException('Only clients can start a case');
    }

    const current = user.inviteCaseId
      ? await this.caseModel.findById(user.inviteCaseId)
      : null;
    if (current && !this.isSetAside(current)) {
      if (current.owner.toString() !== userId) {
        throw new BadRequestException(
          "You have joined your partner's case, so you can't start a separate one.",
        );
      }
      return current;
    }

    // Claim the slot before issuing a Case ID, so two simultaneous requests
    // cannot both create a case (and burn a number).
    const id = new Types.ObjectId();
    const claimed = await this.userModel.updateOne(
      { _id: user._id, inviteCaseId: user.inviteCaseId ?? null },
      { $set: { inviteCaseId: id } },
    );
    if (!claimed.modifiedCount) {
      const fresh = await this.userModel.findById(userId);
      const existing = fresh?.inviteCaseId
        ? await this.caseModel.findById(fresh.inviteCaseId)
        : null;
      if (existing) return existing;
      throw new ConflictException('Could not start your case. Please try again.');
    }

    try {
      const created = await this.create(userId, title, id);
      await this.recordAccountHistory(created._id, userId, 'Partner 1');
      this.recordAudit({
        caseId: created._id,
        userId,
        action: AuditAction.CREATED,
        stage: 'Case created',
        notes: created.caseNumber
          ? `Case ${created.caseNumber} created`
          : 'Case created',
      });
      return created;
    } catch (err) {
      await this.userModel.updateOne(
        { _id: user._id, inviteCaseId: id },
        { $set: { inviteCaseId: user.inviteCaseId ?? null } },
      );
      throw err;
    }
  }

  // ---------------------------------------------------------------------
  // Joining a partner's case with an account that already exists
  // ---------------------------------------------------------------------

  // True when a questionnaire answer holds something the user typed. Booleans
  // are ignored: they are almost always untouched defaults.
  private hasContent(value: unknown): boolean {
    if (value === null || value === undefined) return false;
    if (typeof value === 'string') return value.trim().length > 0;
    if (typeof value === 'number') return true;
    if (value instanceof Date) return true;
    if (Array.isArray(value)) return value.some((v) => this.hasContent(v));
    if (typeof value === 'object') {
      if (value instanceof Types.ObjectId) return false;
      const plain =
        typeof (value as any).toObject === 'function'
          ? (value as any).toObject()
          : value;
      return Object.entries(plain as Record<string, unknown>).some(
        ([k, v]) => k !== '_id' && k !== '__v' && this.hasContent(v),
      );
    }
    return false;
  }

  // Does this case hold anything worth protecting: money, answers, progress?
  // An empty draft (at most an agreement choice) is safe to set aside once
  // the owner confirms; anything else needs a person to decide.
  assessCase(
    c: CaseDocument,
    owner?: Pick<User, 'paymentDone'> | null,
  ): { meaningful: boolean; reasons: string[] } {
    const reasons: string[] = [];

    if (
      c.paymentCompleted ||
      owner?.paymentDone ||
      (c.paymentStatus && c.paymentStatus !== PaymentStatus.PENDING)
    ) {
      reasons.push('Payment has been made or started');
    }
    if (c.invitedUser) reasons.push('A partner has already joined');
    if (
      c.workflowStatus &&
      ![CaseWorkflowStatus.NOT_PAID, CaseWorkflowStatus.DRAFT].includes(
        c.workflowStatus,
      )
    ) {
      reasons.push(`Case has progressed to ${c.workflowStatus}`);
    }
    const sections = [
      'myInformation',
      'partnerInformation',
      'jointInformation',
      'independentLegalAdvice',
    ] as const;
    if (sections.some((k) => (c.status as any)?.[k]?.submitted === true)) {
      reasons.push('Sections have been submitted');
    }
    if (sections.some((k) => this.hasContent((c as any)[k]))) {
      reasons.push('Questionnaire answers have been entered');
    }
    if (c.assignedCaseManager || c.assignedLawyerP1 || c.assignedLawyerP2) {
      reasons.push('A case manager or lawyer has been assigned');
    }
    if ((c.totalDocuments ?? 0) > 0 || (c.totalNotes ?? 0) > 0) {
      reasons.push('Documents or notes are attached');
    }

    return { meaningful: reasons.length > 0, reasons };
  }

  // The user's own open cases, other than the one they are being invited to.
  private async ownOpenCases(
    user: UserDocument,
    exceptCaseId?: Types.ObjectId,
  ) {
    const q: Record<string, any> = {
      owner: user._id,
      abandonedAt: null,
      workflowStatus: { $ne: CaseWorkflowStatus.CANCELLED },
    };
    if (exceptCaseId) q._id = { $ne: exceptCaseId };
    return this.caseModel.find(q).exec();
  }

  // One partner per person, in both directions.
  private async assertFreeToLink(user: UserDocument, targetCaseId: Types.ObjectId) {
    const joinedElsewhere = await this.caseModel.exists({
      invitedUser: user._id,
      _id: { $ne: targetCaseId },
    });
    const ownsCouple = await this.caseModel.exists({
      owner: user._id,
      invitedUser: { $ne: null },
      abandonedAt: null,
      _id: { $ne: targetCaseId },
    });
    if (joinedElsewhere || ownsCouple) {
      throw new BadRequestException(
        'Your account is already linked to a partner, so it cannot join another case.',
      );
    }
  }

  private async audit(
    caseId: Types.ObjectId | string,
    userId: string | Types.ObjectId,
    action: string,
    notes?: string,
    extra?: { oldValue?: any; newValue?: any },
  ) {
    // The partner-linking actions have always written here; mirror them into
    // the audit trail the Audit tab reads so nothing is missing from it.
    this.recordAudit({
      caseId,
      userId,
      action: LEGACY_AUDIT_ACTIONS[action] ?? AuditAction.OTHER,
      stage: action,
      notes,
      changedFields:
        extra && (extra.oldValue !== undefined || extra.newValue !== undefined)
          ? { value: { old: extra.oldValue, new: extra.newValue } }
          : undefined,
    });

    try {
      await this.auditLogModel.create({
        caseId: new Types.ObjectId(String(caseId)),
        userId: new Types.ObjectId(String(userId)),
        action,
        notes,
        ...extra,
      });
    } catch (err) {
      // An audit hiccup must not undo a link that already happened.
      console.error(`Failed to write audit log ${action}`, err);
    }
  }

  // Sets a case aside without deleting anything. The Case ID stays attached
  // to it and is never issued again.
  private async setCaseAside(
    c: CaseDocument,
    actorId: string,
    supersededBy: Types.ObjectId,
    reason: string,
  ) {
    await this.caseModel.updateOne(
      { _id: c._id },
      {
        $set: {
          workflowStatus: CaseWorkflowStatus.CANCELLED,
          abandonedAt: new Date(),
          abandonedBy: new Types.ObjectId(actorId),
          abandonedReason: reason,
          supersededByCaseId: supersededBy,
          partnerInvited: false,
          inviteToken: null,
          inviteTokenExpires: null,
        },
      },
    );
    await this.audit(c._id, actorId, 'CASE_SET_ASIDE', reason, {
      oldValue: { workflowStatus: c.workflowStatus },
      newValue: { supersededByCaseId: supersededBy },
    });
  }

  // What the signed-in invitee sees before accepting: who invited them and
  // what would happen to a case they already have.
  async previewInviteForUser(
    userId: string,
    caseId: string,
    token?: string | null,
  ) {
    const user = await this.userModel.findById(userId);
    if (!user) throw new NotFoundException('User not found');

    const invite = await this.partnerInvites.findAcceptable(caseId, user, token);
    const c = await this.caseModel.findById(caseId).populate('owner', 'firstName lastName');
    if (!c) throw new BadRequestException('Invalid invite link');
    // Opening your partner's invitation while signed in as yourself.
    if (idString(c.owner) === String(userId)) {
      throw new BadRequestException(OWN_INVITATION_MESSAGE);
    }

    const own = await this.ownOpenCases(user, c._id);
    const assessed = own.map((oc) => ({
      caseNumber: oc.caseNumber ?? null,
      createdAt: (oc as any).createdAt ?? null,
      ...this.assessCase(oc, user),
    }));
    const conflict = invite.conflict ?? null;
    const owner: any = c.owner;

    return {
      inviter: {
        firstName: owner?.firstName ?? null,
        lastName: owner?.lastName ?? null,
      },
      caseNumber: c.caseNumber ?? null,
      expiresAt: invite.expiresAt,
      emailMatchesInvite:
        (user.email ?? '').trim().toLowerCase() === invite.invitee.email,
      // NONE: nothing to give up. DRAFT: unused, confirm to set it aside.
      // NEEDS_RESOLUTION: has data/payment, staff must decide first.
      // APPROVED: staff cleared it, confirm to proceed.
      ownCase: assessed.some((a) => a.meaningful)
        ? conflict?.outcome === PartnerLinkConflictOutcome.APPROVED
          ? 'APPROVED'
          : 'NEEDS_RESOLUTION'
        : assessed.length
          ? 'DRAFT'
          : 'NONE',
      ownCases: assessed,
      resolutionRequested: !!conflict && !conflict.resolvedAt,
    };
  }

  // A signed-in user with an existing account accepts a partner invitation.
  // Their account is linked to the inviter's case as the secondary applicant;
  // nothing is created, no Case ID is issued, no account is deleted.
  async acceptInviteAsExistingUser(
    userId: string,
    caseId: string,
    token: string | null | undefined,
    confirmSetAsideOwnCase: boolean,
  ) {
    const user = await this.userModel.findById(userId);
    if (!user) throw new NotFoundException('User not found');
    if (user.role !== 'end_user') {
      throw new ForbiddenException(
        'Only client accounts can join a case as a partner',
      );
    }

    const invite = await this.partnerInvites.findAcceptable(caseId, user, token);
    const c = await this.caseModel.findById(caseId);
    if (!c) throw new BadRequestException('Invalid invite link');

    // req.user.id is an ObjectId, so compare as strings: a strict compare with
    // it never matched, and an owner could join their own case as Partner 2.
    if (idString(c.owner) === String(userId)) {
      throw new BadRequestException(OWN_INVITATION_MESSAGE);
    }
    if (c.invitedUser) {
      throw new BadRequestException('This case already has a partner');
    }
    if (this.isSetAside(c)) {
      throw new BadRequestException('This case is no longer open');
    }

    await this.assertFreeToLink(user, c._id);

    const own = await this.ownOpenCases(user, c._id);
    const assessed = own.map((oc) => ({ oc, ...this.assessCase(oc, user) }));
    const meaningful = assessed.filter((a) => a.meaningful);
    const staffApproved =
      !!invite.conflict?.resolvedAt &&
      invite.conflict.outcome === PartnerLinkConflictOutcome.APPROVED;

    // Real data or payment on their own case: never decided automatically.
    if (meaningful.length && !staffApproved) {
      const reasons = [...new Set(meaningful.flatMap((a) => a.reasons))];
      const wasOpen = !!invite.conflict && !invite.conflict.resolvedAt;
      await this.partnerInvites.flagConflict(caseId, {
        userId: user._id,
        existingCaseId: meaningful[0].oc._id,
        reasons,
      });
      if (!wasOpen) {
        await this.audit(
          c._id,
          userId,
          'PARTNER_LINK_FLAGGED',
          `Invited partner already has case ${meaningful[0].oc.caseNumber ?? meaningful[0].oc._id}`,
          { newValue: { existingCaseId: meaningful[0].oc._id, reasons } },
        );
        await this.notifyStaffOfLinkConflict(
          c,
          meaningful[0].oc,
          reasons,
        );
      }
      return {
        success: false,
        linked: false,
        resolutionRequired: true,
        message:
          'You already have a case with information or a payment on it. We have asked our team to review this before linking you to your partner. Nothing has been changed, and we will contact you.',
      };
    }

    if (assessed.length && !confirmSetAsideOwnCase) {
      throw new ConflictException({
        code: 'CONFIRM_SET_ASIDE_OWN_CASE',
        message:
          'You have an unused case of your own. Confirm that you want to set it aside and join your partner’s case instead. It will not be deleted.',
        ownCases: assessed.map((a) => a.oc.caseNumber ?? String(a.oc._id)),
      });
    }

    // One partner per case: the claim is conditional, so a concurrent accept
    // cannot link a second person.
    const claimed = await this.caseModel.updateOne(
      { _id: c._id, invitedUser: null },
      {
        $set: {
          invitedUser: user._id,
          inviteToken: null,
          inviteTokenExpires: null,
        },
      },
    );
    if (!claimed.modifiedCount) {
      throw new BadRequestException('This case already has a partner');
    }

    try {
      await this.userModel.updateOne(
        { _id: user._id },
        {
          $set: {
            endUserType: 'user2',
            invitedBy: c.owner,
            inviteCaseId: c._id,
          },
        },
      );
      await this.userModel.updateOne(
        { _id: c.owner },
        { $set: { invitedUser: user._id } },
      );
    } catch (err) {
      await this.caseModel.updateOne(
        { _id: c._id, invitedUser: user._id },
        { $set: { invitedUser: null } },
      );
      throw err;
    }

    for (const a of assessed) {
      await this.setCaseAside(
        a.oc,
        userId,
        c._id,
        'Owner joined their partner’s case',
      );
    }
    await this.partnerInvites.markAccepted(caseId, user);
    await this.partnerInvites.revokeOutstanding({
      email: user.email,
      ownCaseIds: own.map((o) => o._id),
      exceptCaseId: c._id,
    });
    await this.recordAccountHistory(c._id, userId, 'Partner 2');
    await this.audit(c._id, userId, 'PARTNER_LINKED', 'Existing account linked as partner', {
      newValue: { partnerId: user._id },
    });
    await this.notifyPartnerJoined(caseId);

    return { success: true, linked: true, caseId: String(c._id) };
  }

  // An open invitation addressed to this signed-in client's email, for
  // someone who signed up on their own instead of using the emailed link.
  // The token is never exposed: acceptance is by being signed in as the
  // invited (verified) address.
  async pendingInviteFor(userId: string) {
    const user = await this.userModel.findById(userId);
    if (!user || user.role !== 'end_user' || !user.emailVerified) {
      return { invite: null };
    }

    const joined = await this.caseModel.exists({ invitedUser: user._id });
    if (joined) return { invite: null };

    const invite = await this.partnerInvites.findPendingForEmail(user.email);
    if (!invite) return { invite: null };

    const c = await this.caseModel
      .findById(invite.caseId)
      .populate('owner', 'firstName lastName')
      .exec();
    const owner: any = c?.owner;
    if (
      !c ||
      c.invitedUser ||
      this.isSetAside(c) ||
      String(owner?._id) === String(user._id)
    ) {
      return { invite: null };
    }

    return {
      invite: {
        caseId: String(c._id),
        caseNumber: c.caseNumber ?? null,
        inviterFirstName: owner?.firstName ?? null,
        inviterLastName: owner?.lastName ?? null,
        expiresAt: invite.expiresAt,
        resolutionRequested: !!invite.conflict && !invite.conflict.resolvedAt,
      },
    };
  }

  private async staffEmailsFor(c: CaseDocument): Promise<string[]> {
    // A case with a case manager: that case manager only.
    if (c.assignedCaseManager) {
      const cm = await this.userModel
        .findOne({ _id: c.assignedCaseManager, active: { $ne: false } })
        .select('email')
        .lean()
        .exec();
      if ((cm as any)?.email) return [(cm as any).email];
    }

    // No (active) case manager: the configured list plus the admins.
    const emails = new Set<string>();
    (this.config.get<string>('CASE_MANAGER_EMAILS') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .forEach((e) => emails.add(e));

    const staff = await this.userModel
      .find({ role: { $in: ['admin', 'superadmin'] }, active: { $ne: false } })
      .select('email')
      .lean()
      .exec();
    staff.forEach((s: any) => s.email && emails.add(s.email));
    return [...emails];
  }

  private async notifyStaffOfLinkConflict(
    target: CaseDocument,
    existing: CaseDocument,
    reasons: string[],
  ) {
    try {
      const subject = `Partner link needs review — ${target.caseNumber ?? target._id}`;
      const body = `The partner invited to case ${target.caseNumber ?? target._id} already has their own case (${existing.caseNumber ?? existing._id}) that holds data or a payment.

Why it was held:
- ${reasons.join('\n- ')}

Nothing has been merged, deleted or linked. Open case ${target.caseNumber ?? target._id} to approve or reject the link.`;
      for (const to of await this.staffEmailsFor(target)) {
        await this.mailService.sendMail(to, subject, body);
      }
    } catch (err) {
      console.error('Failed to notify staff of partner link conflict', err);
    }
  }

  // Staff decision on a held link. APPROVED lets the invitee confirm and
  // join (their own case is set aside, never deleted); REJECTED withdraws
  // the invitation.
  async resolvePartnerConflict(
    caseId: string,
    actorId: string,
    outcome: PartnerLinkConflictOutcome,
    note?: string,
  ) {
    if (!Types.ObjectId.isValid(caseId)) {
      throw new BadRequestException('Invalid case id');
    }
    const c = await this.caseModel.findById(caseId);
    if (!c) throw new NotFoundException('Case not found');

    await this.partnerInvites.resolveConflict(caseId, actorId, outcome, note);
    await this.audit(
      c._id,
      actorId,
      outcome === PartnerLinkConflictOutcome.APPROVED
        ? 'PARTNER_LINK_APPROVED'
        : 'PARTNER_LINK_REJECTED',
      note,
    );
    return this.getInvite(caseId, true);
  }
  // ============================================================
  // DUMMY PAYMENT (the client's own payment screen)
  //
  // There is no payment provider wired up yet, so this stands in for one: it
  // checks who is paying and what the price is, records the payment on the
  // case together with the service it bought, and moves the case out of
  // NOT_PAID. The card number never leaves this method.
  // ============================================================

  // What the payment screen needs to render: the chosen service, its price,
  // and whether the case has already been paid for.
  async getCasePayment(caseId: string, userId: string, agreementTypeHint?: string) {
    const { case: c } = await this.loadCaseForPayer(caseId, userId);

    // The screen may be opened straight after a service was chosen, before the
    // client's cached case has caught up, so an explicit service wins. Failing
    // that it is the service the case has bought, or -- the usual case here,
    // since nothing is bought yet -- the owner's provisional pick.
    const agreementType = isPayableAgreementType(agreementTypeHint)
      ? agreementTypeHint
      : chosenAgreementType(c);

    const price = priceFor(agreementType);
    const paid =
      !!c.paymentCompleted || c.paymentStatus === PaymentStatus.COMPLETED;

    return {
      caseId: c._id.toString(),
      caseNumber: c.caseNumber ?? null,
      agreementType,
      serviceName: price?.name ?? null,
      serviceDescription: price?.description ?? null,
      amount: price?.amount ?? 0,
      currency: PAYMENT_CURRENCY,
      display: formatGbp(price?.amount ?? 0),
      payable: isPayableAgreementType(agreementType),
      paid,
      paymentStatus: c.paymentStatus ?? PaymentStatus.PENDING,
      payment: this.publicPayment(c.payment),
    };
  }

  async payForCase(
    caseId: string,
    userId: string,
    dto: {
      agreementType?: string;
      email: string;
      cardNumber: string;
      expiry: string;
      cvc: string;
      nameOnCard: string;
      country: string;
      postalCode: string;
    },
  ) {
    const { case: c } = await this.loadCaseForPayer(caseId, userId);

    if (c.paymentCompleted || c.paymentStatus === PaymentStatus.COMPLETED) {
      throw new ConflictException('This case has already been paid for');
    }

    // The service the payment is for: what was sent, otherwise what the case
    // already has or was provisionally picked. Either way it has to be one that
    // can actually be bought.
    const agreementType = dto.agreementType ?? chosenAgreementType(c);
    if (!isPayableAgreementType(agreementType)) {
      throw new BadRequestException(
        'Choose the service you want before paying for it',
      );
    }

    const price = priceFor(agreementType)!;

    // Only one initial payment per couple: claim the case and both people
    // before anything is charged (a second attempt gets a 409 instead).
    const roleModels = { caseModel: this.caseModel, userModel: this.userModel };
    await claimInitialPayment(roleModels, String(c._id), String(userId));

    const digits = dto.cardNumber.replace(/\D/g, '');
    const last4 = digits.slice(-4);
    const brand = this.cardBrand(digits);
    const reference = 'PAY-' +
      Date.now().toString(36).toUpperCase() +
      '-' +
      crypto.randomBytes(3).toString('hex').toUpperCase();

    const previousStatus = c.paymentStatus ?? PaymentStatus.PENDING;
    const previousAgreementType = c.agreementType ?? null;

    // Paying for a service is what chooses it. This is the one place a client
    // payment writes agreementType, so a selection the owner walked away from
    // at this screen leaves the case with no service on it at all. The
    // provisional pick has done its job, so it is cleared.
    c.agreementType = agreementType;
    if (c.onboarding) {
      c.onboarding.pendingAgreementType = null;
      c.markModified('onboarding');
    }
    c.paymentCompleted = true;
    c.paymentStatus = PaymentStatus.COMPLETED;
    c.workflowStatus = CaseWorkflowStatus.DRAFT;
    c.payment = {
      provider: 'dummy',
      reference,
      status: PaymentStatus.COMPLETED,
      agreementType,
      amount: price.amount,
      currency: PAYMENT_CURRENCY,
      email: dto.email,
      nameOnCard: dto.nameOnCard,
      cardBrand: brand,
      cardLast4: last4,
      country: dto.country,
      postalCode: dto.postalCode,
      paidAt: new Date(),
      paidBy: new Types.ObjectId(userId),
    } as any;

    // The payer is Partner 1 from now on (case-roles.ts). The audit trail
    // records who that is (and any swap) from the case save itself
    // (MAIN_APPLICANT_DESIGNATED, case-tracking.plugin.ts).
    // A ceremony the couple acknowledged as close makes the case High priority.
    const closeCeremony = applyPaymentPriority(c);
    try {
      await establishCaseRoles(roleModels, c, String(userId));
      await c.save();
    } catch (err) {
      await releasePaymentClaim(roleModels, String(c._id));
      throw err;
    }
    await releasePaymentClaim(roleModels, String(c._id));
    if (closeCeremony) {
      void this.mailService
        .sendCeremonyApproachingToCaseManagers(c, closeCeremony)
        .catch((err) => console.error('Failed to tell the case managers about a close ceremony', err));
    }
    const setAside = await setAsideDuplicateDrafts(roleModels, c);
    if (setAside) {
      this.recordAudit({
        caseId: c._id,
        userId,
        action: AuditAction.UPDATED,
        module: AuditModuleName.PAYMENT,
        stage: 'Registration and payment',
        notes: `${setAside} duplicate unpaid draft(s) for this couple set aside`,
      });
    }

    // The dashboard and the profile read this flag off the user, so the payer
    // is marked as having paid as well.
    await this.userModel
      .updateOne(
        { _id: new Types.ObjectId(userId) },
        { $set: { paymentDone: true } },
      )
      .exec();

    const changedFields: Record<string, { old: any; new: any }> = {
      paymentStatus: { old: previousStatus, new: PaymentStatus.COMPLETED },
      paymentCompleted: { old: false, new: true },
    };
    if (previousAgreementType !== agreementType) {
      changedFields.agreementType = {
        old: previousAgreementType,
        new: agreementType,
      };
    }

    this.recordAudit({
      caseId: c._id,
      userId,
      action: AuditAction.PAYMENT_SUCCEEDED,
      module: AuditModuleName.PAYMENT,
      stage: 'Registration and payment',
      notes:
        'Paid ' +
        formatGbp(price.amount) +
        ' for ' +
        price.name +
        ' (test payment, ref ' +
        reference +
        ')',
      changedFields,
    });

    // EM-004: payment confirmation and receipt, to the payer's account email.
    // The payment is saved; a mail problem must not report it as failed.
    try {
      const payer = await this.userModel
        .findById(userId)
        .select('email firstName')
        .lean()
        .exec();
      if ((payer as any)?.email) {
        await this.mailService.sendPaymentConfirmed((payer as any).email, {
          firstName: (payer as any).firstName,
          paymentId: reference,
          amount: formatGbp(price.amount),
          paidAt: (c.payment as any)?.paidAt ?? new Date(),
          serviceName: price.name,
        });
      }
    } catch (err) {
      console.error(`Failed to send the payment confirmation for case ${c.caseNumber ?? c._id}`, err);
    }

    return {
      paid: true,
      caseId: c._id.toString(),
      caseNumber: c.caseNumber ?? null,
      agreementType,
      serviceName: price.name,
      amount: price.amount,
      currency: PAYMENT_CURRENCY,
      display: formatGbp(price.amount),
      paymentStatus: c.paymentStatus,
      workflowStatus: c.workflowStatus,
      payment: this.publicPayment(c.payment),
    };
  }

  // Only the two people on the case may see or make its payment. Staff are
  // left out on purpose: a case manager marking a case paid goes through
  // markPaymentCompleted, which is audited as a staff correction.
  private async loadCaseForPayer(caseId: string, userId: string) {
    if (!Types.ObjectId.isValid(caseId)) {
      throw new BadRequestException('Invalid case id');
    }
    const c = await this.caseModel.findById(caseId);
    if (!c) throw new NotFoundException('Case not found');

    const isOwner = c.owner?.toString() === userId.toString();
    const isPartner = c.invitedUser?.toString() === userId.toString();
    if (!isOwner && !isPartner) {
      throw new ForbiddenException('This is not your case');
    }

    return { case: c, isOwner };
  }

  // Worked out from the leading digits, for the receipt line only.
  private cardBrand(digits: string): string {
    if (/^4/.test(digits)) return 'Visa';
    if (/^(5[1-5]|2[2-7])/.test(digits)) return 'Mastercard';
    if (/^3[47]/.test(digits)) return 'American Express';
    if (/^6(011|5)/.test(digits)) return 'Discover';
    return 'Card';
  }

  // Never returns anything that could be used to charge the card again.
  private publicPayment(payment?: any | null) {
    if (!payment) return null;
    return {
      reference: payment.reference ?? null,
      status: payment.status ?? null,
      agreementType: payment.agreementType ?? null,
      amount: payment.amount ?? 0,
      currency: payment.currency ?? PAYMENT_CURRENCY,
      display: formatGbp(payment.amount ?? 0),
      cardBrand: payment.cardBrand ?? null,
      cardLast4: payment.cardLast4 ?? null,
      email: payment.email ?? null,
      nameOnCard: payment.nameOnCard ?? null,
      paidAt: payment.paidAt ?? null,
    };
  }

  async markPaymentCompleted(caseId: string, actorId: string) {
    const c = await this.caseModel.findById(caseId);

    if (!c) {
      throw new NotFoundException('Case not found');
    }

    // Staff marking a case paid: nobody in the couple paid, so the
    // provisional owner becomes Partner 1 (case-roles.ts).
    const roleModels = { caseModel: this.caseModel, userModel: this.userModel };
    if (!c.paymentCompleted) {
      const other = await otherPersonOf(roleModels, c, String(c.owner));
      await assertNoOtherPaidCase(roleModels, String(c._id), [String(c.owner), other ?? '']);
    }

    const previousStatus = c.paymentStatus;
    c.paymentCompleted = true;
    c.paymentStatus = PaymentStatus.COMPLETED;

    c.workflowStatus = CaseWorkflowStatus.DRAFT;

    await establishCaseRoles(roleModels, c, null);
    await c.save();
    await setAsideDuplicateDrafts(roleModels, c);

    this.recordAudit({
      caseId: c._id,
      userId: actorId,
      action: AuditAction.PAYMENT_SUCCEEDED,
      module: AuditModuleName.PAYMENT,
      stage: 'Registration and payment',
      notes: 'Payment confirmed',
      changedFields: {
        paymentStatus: { old: previousStatus ?? null, new: PaymentStatus.COMPLETED },
      },
    });

    return c;
  }

  async findById(id: string, populate = false): Promise<CaseDocument | null> {
    if (!Types.ObjectId.isValid(id)) return null;
    const q = this.caseModel.findById(id);
    if (populate) {
      q.populate([
        { path: 'owner' },
        { path: 'invitedUser' },
        { path: 'assignedCaseManager', select: 'firstName lastName email role' },
        // The chosen solicitor is shown with their firm, so pull the company
        // through too -- a bare populate leaves `company` as an id.
        {
          path: 'preQuestionnaireUser1.selectedLawyer',
          populate: { path: 'company', select: 'name vatStatus' },
        },
        {
          path: 'preQuestionnaireUser2.selectedLawyer',
          populate: { path: 'company', select: 'name vatStatus' },
        },
      ]);
    }
    return q.exec();
  }
  async findAll(actor?: { id?: string; role?: string }): Promise<CaseDocument[]> {
    return this.caseModel.find().exec();
  }
  async findByUser(userId: string | Types.ObjectId): Promise<CaseDocument[]> {
    const id = typeof userId === 'string' ? new Types.ObjectId(userId) : userId;
    return this.caseModel
      .find({
        $or: [{ owner: id }, { invitedUser: id }],
        // Cases the user gave up on stay on record but are not theirs to work on.
        abandonedAt: null,
      })
      .exec();
  }
  async findByCaseId(
    caseId: Types.ObjectId | null,
  ): Promise<CaseDocument | null> {
    return this.caseModel.findOne({ _id: caseId }).exec();
  }
  // Links a newly registered partner. One partner per case: the update only
  // applies while the slot is empty (or already theirs), so it can never
  // replace someone who has joined.
  async attachInvitedUser(
    caseId: string,
    userId: string,
  ): Promise<CaseDocument> {
    const saved = await this.caseModel.findOneAndUpdate(
      {
        _id: caseId,
        $or: [{ invitedUser: null }, { invitedUser: new Types.ObjectId(userId) }],
      },
      {
        $set: {
          invitedUser: new Types.ObjectId(userId),
          inviteToken: null,
          inviteTokenExpires: null,
        },
      },
      { new: true },
    );
    if (!saved) {
      const exists = await this.caseModel.exists({ _id: caseId });
      if (!exists) throw new NotFoundException('Case not found');
      throw new BadRequestException('This case already has a partner');
    }

    await this.recordAccountHistory(saved._id, userId, 'Partner 2');
    this.recordAudit({
      caseId: saved._id,
      userId,
      action: AuditAction.INVITE_ACCEPTED,
      module: AuditModuleName.INVITATION,
      stage: 'Partner joined',
      notes: 'Invitation accepted; partner linked to the case',
    });

    await this.notifyPartnerJoined(caseId);
    return saved;
  }

  // Tells the primary applicant that their partner has joined.
  private async notifyPartnerJoined(caseId: string) {
    try {
      const populated = await this.caseModel.findById(caseId).populate('owner invitedUser').lean().exec();
      const ownerEmail = (populated?.owner as any)?.email;
      const ownerName = (populated?.owner as any)?.firstName || 'there';
      const partnerName = (populated?.invitedUser as any)?.firstName || 'Your partner';
      // APP_SERVER_URL is the API; links go to the site.
      const dashboardUrl = this.mailService.appUrl(CLIENT_PATHS.dashboard);

      if (ownerEmail) {
        await this.mailService.sendPartnerJoinedNotification(ownerEmail, ownerName, partnerName, dashboardUrl);
      }
    } catch (err) {
      console.error('Failed to send partner joined notification', err);
    }
  }

  // Onboarding belongs to the case owner (user 1) only; the invited partner
  // (user 2) never goes through it.
  async getOnboarding(caseId: string, userId: string) {
    if (!Types.ObjectId.isValid(caseId)) {
      throw new BadRequestException('Invalid case id');
    }
    const c = await this.caseModel.findById(caseId).lean().exec();
    if (!c) throw new NotFoundException('Case not found');
    // Both partners may read it (either can choose the service before payment).
    if (c.owner?.toString() !== userId.toString() && c.invitedUser?.toString() !== userId.toString()) {
      throw new ForbiddenException('Forbidden');
    }
    return {
      completed: !!c.onboarding?.completed,
      // What the case HAS, which stays null until it is paid for, and what was
      // picked towards it. The selector re-fills from the pick and locks on
      // the first.
      agreementType: c.agreementType ?? null,
      pendingAgreementType: c.onboarding?.pendingAgreementType ?? null,
      // Either partner may pay until the case is paid for.
      paid: !!c.paymentCompleted || c.paymentStatus === PaymentStatus.COMPLETED,
      completedAt: c.onboarding?.completedAt ?? null,
    };
  }

  async completeOnboarding(
    caseId: string,
    userId: string,
    dto: {
      agreementType: string;
      residesInUK: boolean;
      ceremonyDate?: string;
      ceremonyTimingAcknowledged?: boolean;
    },
  ) {
    if (!Types.ObjectId.isValid(caseId)) {
      throw new BadRequestException('Invalid case id');
    }
    const c = await this.caseModel.findById(caseId);
    if (!c) throw new NotFoundException('Case not found');
    // Before payment either partner may choose the service (whoever pays
    // becomes Partner 1); once paid, only Partner 1 can change it.
    const isOwner = c.owner?.toString() === userId.toString();
    const isPartner = c.invitedUser?.toString() === userId.toString();
    const paid = !!c.paymentCompleted || c.paymentStatus === PaymentStatus.COMPLETED;
    if (!isOwner && !(isPartner && !paid)) {
      throw new ForbiddenException('Only Partner 1 can change the service once the case is paid for');
    }

    // Once the case is paid for, the service it bought is the service it has.
    if (paid && c.agreementType && c.agreementType !== dto.agreementType) {
      throw new BadRequestException(
        'This case has been paid for, so its service can no longer be changed',
      );
    }

    const prev = c.onboarding;
    const previousPick = prev?.pendingAgreementType ?? null;

    // The planned ceremony date, when the service asks for it: the same rules
    // as the questionnaire (ceremony-timing.ts). Within 28 days the couple
    // cannot go on alone; 29-35 days needs the risk acknowledged. A payment
    // for a case acknowledged this way marks it High priority.
    const ceremonyDate = dto.ceremonyDate?.trim() || null;
    const timing = ceremonyDate ? ceremonyTimingStatus(ceremonyDate) : null;
    if (ceremonyDate && !timing) {
      throw new BadRequestException('Enter a valid ceremony date.');
    }
    if (!paid && timing === 'UNDER_28_DAYS_BLOCKED') {
      throw new BadRequestException(CEREMONY_BLOCKED_MESSAGE);
    }
    const acknowledged = timing === 'TIGHT_TIMELINE_ACK' && dto.ceremonyTimingAcknowledged === true;
    if (!paid && timing === 'TIGHT_TIMELINE_ACK' && !acknowledged) {
      throw new BadRequestException(
        'Your ceremony is close: tick "I understand and would like to continue" to go on.',
      );
    }
    // Once paid, a later visit to this screen does not change what was
    // recorded at checkout.
    const ceremony = paid
      ? {
          ceremonyDate: (prev as any)?.ceremonyDate ?? null,
          ceremonyTimingStatus: (prev as any)?.ceremonyTimingStatus ?? null,
          ceremonyTimingAcknowledged: (prev as any)?.ceremonyTimingAcknowledged ?? false,
          ceremonyTimingAcknowledgedAt: (prev as any)?.ceremonyTimingAcknowledgedAt ?? null,
        }
      : {
          ceremonyDate,
          ceremonyTimingStatus: timing,
          ceremonyTimingAcknowledged: acknowledged,
          ceremonyTimingAcknowledgedAt: acknowledged ? new Date() : null,
        };

    // Deliberately NOT `c.agreementType`. Choosing a service is not buying one:
    // the pick is held on the onboarding record and only becomes the case's
    // agreementType when the payment goes through (payForCase / markCasePaid).
    // That is what lets the owner come back from the payment screen and pick
    // again, and what keeps an unpaid case from showing a chosen service.
    c.onboarding = {
      completed: true,
      completedAt: prev?.completedAt ?? new Date(),
      completedBy: prev?.completedBy ?? new Types.ObjectId(userId),
      residesInUK: dto.residesInUK,
      pendingAgreementType: paid ? null : dto.agreementType,
      ...ceremony,
    } as any;
    await c.save();

    this.recordAudit({
      caseId: c._id,
      userId,
      action: AuditAction.FORM_SUBMITTED,
      module: AuditModuleName.FORM,
      stage: 'Onboarding',
      notes: paid
        ? `Service confirmed: ${dto.agreementType}`
        : `Service chosen, pending payment: ${dto.agreementType}`,
      changedFields: {
        'onboarding.pendingAgreementType': {
          old: previousPick,
          new: paid ? null : dto.agreementType,
        },
      },
    });

    return {
      completed: true,
      agreementType: c.agreementType ?? null,
      pendingAgreementType: c.onboarding?.pendingAgreementType ?? null,
      paid,
      completedAt: c.onboarding?.completedAt,
    };
  }

  // Staff see the full link conflict (the other case and why it was held).
  // The inviter only learns that the link is waiting on a review: what the
  // invited person has on their own account is not theirs to see.
  async getInvite(caseId: string, forStaff = false) {
    const result: any = await this.getInviteBase(caseId, forStaff);
    // Staff also learn whether the invited person already has an account, and
    // whether it can be deleted so they can register through the invitation.
    if (forStaff && result) {
      result.inviteeAccount = await this.describeInviteeAccount(caseId);
    }
    return result;
  }

  private async getInviteBase(caseId: string, forStaff: boolean) {
    const result: any = await this.partnerInvites.getForCase(caseId);
    const conflict = result?.invite?.conflict;
    if (!conflict) return result;

    if (!forStaff) {
      result.invite.conflict = {
        open: !conflict.resolvedAt,
        outcome: conflict.outcome ?? null,
      };
      return result;
    }

    const existing = await this.caseModel
      .findById(conflict.existingCaseId)
      .select('caseNumber workflowStatus paymentCompleted')
      .lean()
      .exec();
    result.invite.conflict = {
      ...conflict,
      open: !conflict.resolvedAt,
      existingCase: existing
        ? {
            _id: String(existing._id),
            caseNumber: existing.caseNumber ?? null,
            workflowStatus: existing.workflowStatus,
            paymentCompleted: !!existing.paymentCompleted,
          }
        : null,
    };
    return result;
  }

  async invite(caseId: string, inviterId: string, dto: InvitePartnerDto) {
    const c = await this.caseModel.findById(caseId);

    if (!c) {
      throw new NotFoundException('Case not found');
    }

    if (this.isSetAside(c)) {
      throw new BadRequestException('This case is no longer open');
    }

    // A partner who already joined can't be re-invited (until removed).
    await this.partnerInvites.assertCanInvite(caseId);
    if (c.invitedUser) {
      throw new BadRequestException('Your partner has already joined this case');
    }

    // One partner per person. If the address already has an account, the
    // person signs in and accepts; they are never asked to register again or
    // to delete anything.
    const inviteeEmail = dto.email.trim().toLowerCase();
    const owner = await this.userModel.findById(c.owner).select('email firstName lastName');
    if (owner?.email === inviteeEmail) {
      throw new BadRequestException("You can't invite yourself");
    }
    const existingAccount = await this.userModel.findOne({ email: inviteeEmail });
    if (existingAccount) {
      if (existingAccount.role !== 'end_user') {
        throw new BadRequestException(CANNOT_INVITE_MESSAGE);
      }
      const linkedElsewhere = await this.caseModel.exists({
        invitedUser: existingAccount._id,
        _id: { $ne: c._id },
      });
      const ownsCouple = await this.caseModel.exists({
        owner: existingAccount._id,
        invitedUser: { $ne: null },
        abandonedAt: null,
      });
      if (linkedElsewhere || ownsCouple) {
        throw new BadRequestException(CANNOT_INVITE_MESSAGE);
      }
    }

    const token = crypto.randomBytes(32).toString('hex');

    const expires = new Date(
      Date.now() +
        Number(this.config.get('INVITE_TOKEN_EXPIRY_HOURS') || 72) *
          3600 *
          1000,
    );

    c.invitedEmail = dto.email;

    c.partnerInvited = true;

    // Kept as a hash only, like the invite record's tokenHash: the link in the
    // email is the only copy of the token (checked in AuthService.acceptInvite).
    c.inviteToken = `sha256:${PartnerInviteService.hashToken(token)}`;

    c.inviteTokenExpires = expires;

    c.partnerInviteDetails = {
      firstName: dto.firstName,
      middleName: dto.middleName?.trim() || undefined,
      lastName: dto.lastName,
      email: dto.email,
      mobileNumber: dto.mobileNumber,
      relationshipStatus: dto.relationshipStatus,
      targetWeddingDate: dto.targetWeddingDate,
      personalMessage: dto.personalMessage,
    };

    await c.save();

    // Track the invite (status, opens, resends, who registered).
    await this.partnerInvites.recordSent(caseId, inviterId, dto, token, expires);

    const params = new URLSearchParams({
      token,
      caseId: c._id.toString(),
      email: dto.email,
      firstName: dto.firstName || '',
      middleName: dto.middleName || '',
      lastName: dto.lastName || '',
      mobileNumber: dto.mobileNumber || '',
      relationshipStatus: dto.relationshipStatus || '',
      targetWeddingDate: dto.targetWeddingDate
        ? new Date(dto.targetWeddingDate).toISOString()
        : '',
      personalMessage: dto.personalMessage || '',
    });

    // Existing accounts go straight to the sign-in-and-accept page; anyone
    // else registers. (The register page also hands an existing account over
    // to sign-in, for someone who signed up after the invite was sent.)
    const baseUrl = this.config.get('APP_BASE_URL');
    const inviteUrl = existingAccount
      ? `${baseUrl}/accept-invite?${new URLSearchParams({ caseId: c._id.toString(), token }).toString()}`
      : `${baseUrl}/register-partner?${params.toString()}`;
    try {
      await this.mailService.sendInvite(dto.email, inviteUrl, {
        existingAccount: !!existingAccount,
        inviterName:
          [owner?.firstName, owner?.lastName].filter(Boolean).join(' ').trim() || undefined,
        partnerName: dto.firstName || undefined,
        personalMessage: dto.personalMessage || undefined,
        targetWeddingDate: dto.targetWeddingDate
          ? formatEmailDate(dto.targetWeddingDate) || undefined
          : undefined,
      });
    } catch (err) {
      // The invitation itself is saved; say so instead of a bare 500, so the
      // applicant knows to send it again.
      console.error(`Invite email to ${dto.email} for case ${c.caseNumber ?? c._id} failed`, err);
      throw new ServiceUnavailableException(
        'The invitation was saved, but the email could not be sent. Please try sending it again.',
      );
    }

    this.recordAudit({
      caseId: c._id,
      userId: inviterId,
      action: AuditAction.INVITED,
      module: AuditModuleName.INVITATION,
      stage: 'Partner invited',
      notes: `Invitation sent to ${dto.email}`,
    });

    return {
      inviteUrl,
    };
  }

  // async updateQuestionnaireStep(
  //   caseId: string,
  //   stepName: string,
  //   data: any,
  //   actorId: string,
  //   isPrivileged = false,
  // ): Promise<CaseDocument> {
  //   const c = await this.caseModel.findById(caseId);

  //   if (!c) {
  //     throw new NotFoundException('Case not found');
  //   }

  //   const config = this.STEP_MAP[stepName as keyof typeof this.STEP_MAP];

  //   if (!config) {
  //     throw new BadRequestException('Invalid step');
  //   }

  //   const { section, field } = config;

  //   (c as any)[section] = (c as any)[section] || {};

  //   (c as any)[section][field] = data;

  //   const status = this.ensureSectionStatus(c, section);

  //   status.submitted = true;
  //   status.submittedBy = new Types.ObjectId(actorId);
  //   status.submittedAt = new Date();

  //   console.log('c', c);

  //   const isOwner = c.owner?.toString() === actorId.toString();
  //   const isInvited = c.owner?.toString() !== actorId.toString();

  //   if (stepName === 'joint-liabilities-and-debts' && (isOwner || isInvited)) {

  //     const approval = this.ensureApprovalObj(c);

  //     const now = new Date();
  //     if (isOwner) {
  //       approval.user1Approved = true;

  //       approval.user1ApprovedAt = now;
  //     } else {
  //       approval.user2Approved = true;
  //       approval.user2ApprovedAt = now;
  //     }
  //   }

  //   if (stepName === 'review-and-sign') {
  //     if (!this.areAllSectionsSubmitted(c)) {
  //       throw new BadRequestException('All sections must be submitted');
  //     }

  //     const now = new Date();

  //     c.fullyLocked = true;
  //     c.fullyLockedAt = now;
  //     c.fullyLockedBy = new Types.ObjectId(actorId);

  //     for (const name of [
  //       'myInformation',
  //       'partnerInformation',
  //       'jointInformation',
  //       'independentLegalAdvice',
  //     ]) {
  //       const s = this.ensureSectionStatus(c, name);

  //       s.locked = true;
  //       s.lockedBy = new Types.ObjectId(actorId);

  //       s.lockedAt = now;
  //     }
  //   }

  //   await c.save();

  //   return c;
  // }

  async updateQuestionnaireStep(
    caseId: string,
    stepName: string,
    data: any,
    actorId: string,
    isPrivileged = false,
  ): Promise<CaseDocument> {
    const c = await this.caseModel.findById(caseId);
    if (!c) throw new NotFoundException('Case not found');

    const config = this.STEP_MAP[stepName as keyof typeof this.STEP_MAP];
    if (!config) throw new BadRequestException('Invalid step');

    // Only a plain set of answers of a sensible size is stored.
    assertQuestionnaireShape(data);

    const isOwner = c.owner?.toString() === actorId.toString();
    const isInvited = c.invitedUser?.toString() === actorId.toString();

    // Only the couple and staff write to a case; without this any signed-in
    // user could fill in (and mark as submitted) someone else's questionnaire.
    if (!isPrivileged && !isOwner && !isInvited) {
      throw new ForbiddenException('Forbidden');
    }

    // A locked section is read-only for the couple, whichever form it came
    // from: once both partners confirm, the case belongs to the case manager.
    if (!isPrivileged && c.status?.[config.section]?.locked) {
      throw new BadRequestException('This section is already locked');
    }


    // Joint information is filled in over several forms but reviewed as one
    // section. The same turn/lock rules apply to every one of those forms.
    const isJointStep = config.section === 'jointInformation';

    if (isJointStep && !isPrivileged) {
      const existing = c.status?.jointInformation;
      const alreadySubmittedBy = existing?.submittedBy
        ? existing.submittedBy.toString()
        : null;

      if (existing?.locked) {
        throw new BadRequestException('This section is already locked');
      }
      if (this.isJointReviewPending(c)) {
        throw new BadRequestException(
          'This section is pending review by the other party',
        );
      }

      // Before the first review request both partners fill the joint forms
      // in, whichever of them paid. After that the turn rules apply: whoever
      // holds the pen (the partner who sent it back) edits.
      const canSave =
        alreadySubmittedBy === null
          ? isOwner || isInvited
          : alreadySubmittedBy === actorId.toString();

      if (!canSave) {
        throw new ForbiddenException('It is not your turn to edit this section');
      }
    }

    // Everything is read-only for the partner who is waiting: either the
    // sender while the request is being reviewed, or the other partner while
    // whoever sent it back is making their changes. Either partner's
    // information can be edited by the one who holds the pen.
    if (!isPrivileged && !isJointStep) {
      const pending = this.isJointReviewPending(c);
      const sender = c.status?.jointInformation?.submittedBy?.toString();
      const editor = (c as any).approval?.disapprovedBy?.toString();
      const me = actorId.toString();
      // While a review is pending neither partner writes: the sender waits,
      // and the reviewer only reads until they press "Make Changes".
      if (pending || (editor && editor !== me)) {
        throw new BadRequestException(
          'Your information is locked while your partner reviews or edits it',
        );
      }
    }

    const { section, field } = config;

    // The planned ceremony date decides whether the standard online process
    // can continue: inside 28 days the couple cannot save it themselves, and
    // 29-35 days needs the risk acknowledgement. The status is stored with the
    // answers so staff can see and prioritise it.
    if (field === 'personalInformation') {
      data = applyCeremonyTiming(data ?? {}, isPrivileged);
    }

    (c as any)[section] = (c as any)[section] || {};
    (c as any)[section][field] = data;
    c.markModified(section);

    // Joint forms, including the last one, only save. The section goes to the
    // partner for approval when its owner asks for it from the final review
    // page (submitJointInformationForReview) — never as a side effect of a save.
    if (!isJointStep) {
      const status = this.ensureSectionStatus(c, section);
      status.submitted = true;
      status.submittedBy = new Types.ObjectId(actorId);
      status.submittedAt = new Date();
    }

    if (stepName === 'review-and-sign') {
      if (!this.areAllSectionsSubmitted(c)) {
        throw new BadRequestException('All sections must be submitted');
      }
      const now = new Date();
      c.fullyLocked = true;
      c.fullyLockedAt = now;
      c.fullyLockedBy = new Types.ObjectId(actorId);

      for (const name of [
        'myInformation',
        'partnerInformation',
        'jointInformation',
        'independentLegalAdvice',
      ]) {
        const s = this.ensureSectionStatus(c, name);
        s.locked = true;
        s.lockedBy = new Types.ObjectId(actorId);
        s.lockedAt = now;
      }
    }

    try {
      await c.save();
    } catch (err) {
      // An answer the schema refuses (an unknown answer code, a blank choice)
      // is for the person saving to fix: say which, rather than a bare 500.
      if (err instanceof MongooseError.ValidationError) {
        const prefix = `${section}.${field}.`;
        const reasons = Object.entries(err.errors).map(([path, e]: [string, any]) => {
          const where = path.startsWith(prefix) ? path.slice(prefix.length) : path;
          if (e?.kind !== 'enum') return e?.message ?? `${where} is not valid.`;
          const value = e.value === '' || e.value == null ? 'blank' : `"${e.value}"`;
          return `${where} cannot be ${value}.`;
        });
        throw new BadRequestException(
          `This form could not be saved: ${reasons.join(' ')}`,
        );
      }
      throw err;
    }

    this.recordAudit({
      caseId: c._id,
      userId: actorId,
      action: AuditAction.FORM_UPDATED,
      module: AuditModuleName.FORM,
      stage: stepName,
      notes: `${config.section} / ${config.field} saved`,
      userRole: isPrivileged && !isOwner && !isInvited ? 'staff' : undefined,
    });

    return c;
  }

  // Explicitly ask the other partner to review and approve the information.
  // This is the only thing that starts an approval round: filling in the forms
  // (the matrimonial agreement included) just saves them.
  async submitJointInformationForReview(
    caseId: string,
    actorId: string,
    message?: string,
  ): Promise<CaseDocument> {
    const c = await this.caseModel.findById(caseId);
    if (!c) throw new NotFoundException('Case not found');

    const isOwner = c.owner?.toString() === actorId.toString();
    const isInvited = c.invitedUser?.toString() === actorId.toString();
    if (!isOwner && !isInvited) throw new ForbiddenException('Not part of case');

    if (!c.invitedUser) {
      throw new BadRequestException(
        'Your partner has not joined the case yet, so there is nobody to review this.',
      );
    }

    const status = this.ensureSectionStatus(c, 'jointInformation');

    if (status.locked) {
      throw new BadRequestException('This section is already locked');
    }
    if (this.isJointReviewPending(c)) {
      throw new BadRequestException(
        'This section is already pending review by the other party',
      );
    }

    // A partner who sent the case back to make changes has to say why when
    // they send it again.
    const sentBackByMe =
      (c as any).approval?.disapprovedBy?.toString() === actorId.toString();
    const trimmedMessage = (message ?? '').trim();
    if (sentBackByMe && !trimmedMessage) {
      throw new BadRequestException(
        'Please add a message for your partner explaining what you changed',
      );
    }

    const joint = (c as any).jointInformation || {};
    if (
      !this.hasData(joint.jointAssets) ||
      !this.hasData(joint.jointIncomeAndRevenue) ||
      !this.hasData(joint.jointLiabilitiesAndDebts) ||
      !this.hasData(joint.matrimonialAgreement)
    ) {
      throw new BadRequestException(
        'Please complete Joint Assets, Joint Income, Joint Liabilities and the Matrimonial Agreement before sending this for approval',
      );
    }

    // Owner sends the first round; after a disapproval it is the partner who
    // disapproved that fixes the information and sends the next one.
    const alreadySubmittedBy = status.submittedBy
      ? status.submittedBy.toString()
      : null;
    const canSubmit =
      alreadySubmittedBy === null
        ? isOwner
        : alreadySubmittedBy === actorId.toString();

    if (!canSubmit) {
      throw new ForbiddenException(
        alreadySubmittedBy === null
          ? 'Only the case owner can send this section for approval'
          : 'It is not your turn to send this section for approval',
      );
    }

    const now = new Date();
    status.submitted = true;
    status.submittedBy = new Types.ObjectId(actorId);
    status.submittedAt = now;
    c.markModified('status');

    // Sending for review is the sender's own approval of this version; the
    // other partner's approval is what completes the round.
    const approval = this.ensureApprovalObj(c);

    let actionLabel = '';
    if (isOwner) {
      approval.user1Approved = true;
      approval.user1ApprovedAt = now;
      approval.user2Approved = false;
      approval.user2ApprovedAt = null;

      approval.p1ReviewStatus = PartnerReviewStatus.FINAL_SUBMIT;
      approval.p2ReviewStatus = PartnerReviewStatus.IN_REVIEW;
      approval.mutualApprovalAndSnapshot = MutualApprovalStatus.PENDING;

      const hasPreviousSubmit =
        approval.reviewTimeline && approval.reviewTimeline.length > 0;
      actionLabel = hasPreviousSubmit
        ? 'Primary Applicant — Changes Submitted'
        : 'Primary Applicant — Submitted';

      approval.reviewTimeline.push({
        action: actionLabel,
        actor: new Types.ObjectId(actorId),
        actorRole: 'PRIMARY',
        p1Status: PartnerReviewStatus.FINAL_SUBMIT,
        p2Status: PartnerReviewStatus.IN_REVIEW,
        mutualStatus: MutualApprovalStatus.PENDING,
        timestamp: now,
        notes: trimmedMessage || null,
      } as ReviewTimelineEntry);
    } else {
      approval.user2Approved = true;
      approval.user2ApprovedAt = now;
      approval.user1Approved = false;
      approval.user1ApprovedAt = null;

      approval.p1ReviewStatus = PartnerReviewStatus.IN_REVIEW;
      approval.p2ReviewStatus = PartnerReviewStatus.FINAL_SUBMIT;
      approval.mutualApprovalAndSnapshot = MutualApprovalStatus.PENDING;

      actionLabel = 'Secondary Applicant — Changes Submitted';

      approval.reviewTimeline.push({
        action: actionLabel,
        actor: new Types.ObjectId(actorId),
        actorRole: 'SECONDARY',
        p1Status: PartnerReviewStatus.IN_REVIEW,
        p2Status: PartnerReviewStatus.FINAL_SUBMIT,
        mutualStatus: MutualApprovalStatus.PENDING,
        timestamp: now,
        notes: trimmedMessage || null,
      } as ReviewTimelineEntry);
    }

    // The message travels with the changes; a plain first request carries
    // none.
    if (sentBackByMe) {
      approval.disapprovedBy = new Types.ObjectId(actorId);
      approval.disapprovedAt = now;
      approval.disapprovalReason = trimmedMessage;
    } else {
      approval.disapprovedBy = null;
      approval.disapprovedAt = null;
      approval.disapprovalReason = null;
    }

    c.markModified('approval');
    await c.save();

    // Mutual review emails. A first submission and a resubmission after
    // "Make Changes" read differently; both carry the sender's note.
    try {
      const populated = await this.caseModel.findById(c._id).populate('owner invitedUser').lean().exec();
      const caseIdDisplay = (c as any).caseNumber || c._id.toString();
      // APP_SERVER_URL is the API; links go to the site.
      const reviewUrl = this.mailService.appUrl(CLIENT_PATHS.finalReview);
      const caseUrl = this.mailService.appUrl(CLIENT_PATHS.dashboard);

      const submitter = isOwner ? populated?.owner : populated?.invitedUser;
      const reviewer = isOwner ? populated?.invitedUser : populated?.owner;

      const submitterName = (submitter as any)?.firstName || 'Your partner';
      const reviewerName = (reviewer as any)?.firstName || 'there';
      const reviewerEmail = (reviewer as any)?.email;
      const submitterEmail = (submitter as any)?.email;
      const notes = trimmedMessage || null;

      if (sentBackByMe) {
        // Corrected questionnaire resubmitted.
        if (reviewerEmail) {
          await this.mailService.sendPartnerMadeChanges(reviewerEmail, reviewerName, submitterName, caseIdDisplay, reviewUrl, notes);
        }
        if (submitterEmail) {
          await this.mailService.sendUpdatedFormsSubmitted(submitterEmail, submitterName, reviewerName, caseIdDisplay, caseUrl, notes);
        }
      } else {
        // Submit to the partner for review.
        if (reviewerEmail) {
          await this.mailService.sendHandshakeReviewRequest(reviewerEmail, reviewerName, submitterName, caseIdDisplay, reviewUrl, notes);
        }
        if (submitterEmail) {
          await this.mailService.sendSubmissionPendingPartner(submitterEmail, submitterName, reviewerName, caseIdDisplay, caseUrl, notes);
        }
      }
    } catch (err) {
      console.error('Failed to send mutual review emails', err);
    }

    this.recordAudit({
      caseId: c._id,
      userId: actorId,
      action: AuditAction.SUBMITTED_FOR_REVIEW,
      stage: 'Partner review',
      userRole: isOwner ? 'PRIMARY' : 'SECONDARY',
      notes: trimmedMessage ? `${actionLabel} — ${trimmedMessage}` : actionLabel,
    });

    // First request, or a round of changes sent back after "Make Changes".
    await this.notifyOtherPartner(
      c,
      actorId,
      sentBackByMe
        ? NotificationType.CHANGES_SUBMITTED
        : NotificationType.REVIEW_REQUESTED,
      trimmedMessage,
    );

    return c;
  }

  async approveCaseByUser(
  caseId: string,
  actorId: string,
): Promise<CaseDocument> {
  const c = await this.caseModel.findById(caseId);
  if (!c) throw new NotFoundException('Case not found');

  const isOwner = c.owner?.toString() === actorId.toString();
  const isInvited = c.invitedUser?.toString() === actorId.toString();
  if (!isOwner && !isInvited) throw new ForbiddenException('Not part of case');

  const jointStatus = c.status?.jointInformation;
  if (jointStatus?.locked) {
    throw new BadRequestException('Section is already locked');
  }
  if (!jointStatus || !this.isJointReviewPending(c)) {
    throw new BadRequestException(
      'Nothing is pending review: the joint information has not been submitted yet.',
    );
  }
  if (jointStatus.submittedBy?.toString() === actorId.toString()) {
    throw new BadRequestException('You cannot approve your own submission');
  }

  let movedToCaseManager = false;
  // The branch-specific approval label, kept for the audit trail too.
  let approveLabel = '';
  const approval = this.ensureApprovalObj(c);
  const now = new Date();

  if (isOwner) {
    approval.user1Approved = true;
    approval.user1ApprovedAt = now;
    approval.p1ReviewStatus = PartnerReviewStatus.APPROVED;
    approval.mutualApprovalAndSnapshot = MutualApprovalStatus.COMPLETED;
    approval.mutualApprovalCompletedAt = now;

    // Bug 1 fix: mirror P2 hadChanges check so Scenario A gets the correct label.
    const p1HadChanges =
      approval.reviewTimeline &&
      approval.reviewTimeline.some((t: any) =>
        t.action?.includes('Changes Submitted'),
      );
    const p1ApproveAction = p1HadChanges
      ? 'Primary Applicant — Approved Updated Version'
      : 'Primary Applicant — Approved without changes';
    approveLabel = p1ApproveAction;

    approval.reviewTimeline.push({
      action: p1ApproveAction,
      actor: new Types.ObjectId(actorId),
      actorRole: 'PRIMARY',
      p1Status: PartnerReviewStatus.APPROVED,
      p2Status: approval.p2ReviewStatus || PartnerReviewStatus.FINAL_SUBMIT,
      mutualStatus: MutualApprovalStatus.COMPLETED,
      timestamp: now,
    } as ReviewTimelineEntry);
  } else {
    approval.user2Approved = true;
    approval.user2ApprovedAt = now;
    approval.p2ReviewStatus = PartnerReviewStatus.APPROVED;
    approval.mutualApprovalAndSnapshot = MutualApprovalStatus.COMPLETED;
    approval.mutualApprovalCompletedAt = now;

    const hadChanges =
      approval.reviewTimeline &&
      approval.reviewTimeline.some((t: any) =>
        t.action?.includes('Changes Submitted'),
      );
    const approveAction = hadChanges
      ? 'Secondary Applicant — Approved Updated Version'
      : 'Secondary Applicant — Approved without changes';
    approveLabel = approveAction;

    approval.reviewTimeline.push({
      action: approveAction,
      actor: new Types.ObjectId(actorId),
      actorRole: 'SECONDARY',
      p1Status: approval.p1ReviewStatus || PartnerReviewStatus.FINAL_SUBMIT,
      p2Status: PartnerReviewStatus.APPROVED,
      mutualStatus: MutualApprovalStatus.COMPLETED,
      timestamp: now,
    } as ReviewTimelineEntry);
  }

  // Bug 2 note: this entry fires exactly once (after the per-approver entry
  // above), so the timeline never gets a duplicate Mutual Approval entry.
  approval.reviewTimeline.push({
    action: 'Mutual Approval & Snapshot — Completed',
    actor: new Types.ObjectId(actorId),
    actorRole: isOwner ? 'PRIMARY' : 'SECONDARY',
    p1Status: approval.p1ReviewStatus,
    p2Status: approval.p2ReviewStatus,
    mutualStatus: MutualApprovalStatus.COMPLETED,
    timestamp: now,
  } as ReviewTimelineEntry);

  // Freeze snapshot data
  approval.snapshotData = {
    frozenAt: now,
    myInformation: c.myInformation,
    partnerInformation: c.partnerInformation,
    jointInformation: c.jointInformation,
    caseNumber: c.caseNumber,
    title: c.title,
    owner: c.owner,
    invitedUser: c.invitedUser,
  };

  jointStatus.locked = true;
  jointStatus.lockedBy = new Types.ObjectId(actorId);
  jointStatus.lockedAt = now;

  // Both partners have confirmed: freeze the couple-facing sections and
  // hand the case to a case manager. Independent legal advice stays open.
  for (const name of ['myInformation', 'partnerInformation', 'jointInformation']) {
    const s = this.ensureSectionStatus(c, name);
    if (!s.locked && s.submitted) {
      s.locked = true;
      s.lockedBy = new Types.ObjectId(actorId);
      s.lockedAt = now;
    }
  }
  c.markModified('status');
  c.markModified('approval');

  c.workflowStatus = CaseWorkflowStatus.COUPLE_SUBMITTED;
  movedToCaseManager = true;

  await c.save();

  if (movedToCaseManager) {
    try {
      await this.mailService.sendMutualSubmitCompleted(c);
      await this.notifyCaseManagersOfNewCmCase(c);
    } catch (err) {
      console.error(`Failed to notify case managers and applicants for case ${c._id}`, err);
    }
  }

  this.recordAudit({
    caseId: c._id,
    userId: actorId,
    action: AuditAction.APPROVED,
    stage: 'Partner review',
    userRole: isOwner ? 'PRIMARY' : 'SECONDARY',
    notes: approveLabel,
  });

  await this.notifyOtherPartner(c, actorId, NotificationType.AGREEMENT_APPROVED);

  // The handshake closing is a stage of its own: the couple's sections lock
  // and the case passes to a case manager.
  if (movedToCaseManager) {
    // The stage move itself (to Couple Submitted) is recorded separately, with
    // its previous and new values, by the case history hook.
    this.recordAudit({
      caseId: c._id,
      userId: actorId,
      action: AuditAction.APPROVED,
      stage: 'Mutual approval',
      notes: 'Mutual agreement confirmed by both partners; case sent to a case manager',
    });
  }

  return c;
}

async rejectCaseByUser(
  caseId: string,
  actorId: string,
  reason: string,
): Promise<CaseDocument> {
  const c = await this.caseModel.findById(caseId);
  if (!c) throw new NotFoundException('Case not found');

  const isOwner = c.owner?.toString() === actorId.toString();
  const isInvited = c.invitedUser?.toString() === actorId.toString();
  if (!isOwner && !isInvited) throw new ForbiddenException('Not part of case');

  const jointStatus = c.status?.jointInformation;
  if (jointStatus?.locked) {
    throw new BadRequestException('Section is already locked');
  }
  if (!jointStatus || !this.isJointReviewPending(c)) {
    throw new BadRequestException(
      'Nothing is pending review: the joint information has not been submitted yet.',
    );
  }
  if (jointStatus.submittedBy?.toString() === actorId.toString()) {
    throw new BadRequestException('You cannot disapprove your own submission');
  }

  const approval = this.ensureApprovalObj(c);
  const now = new Date();

  // Hand editing control to whoever just disapproved — THEY fix it and
  // resubmit next, not the original submitter.
  jointStatus.submitted = false;
  jointStatus.submittedBy = new Types.ObjectId(actorId);
  jointStatus.submittedAt = null;

  // Fresh round — clear both approval flags.
  approval.user1Approved = false;
  approval.user1ApprovedAt = null;
  approval.user2Approved = false;
  approval.user2ApprovedAt = null;

  if (isOwner) {
    approval.p1ReviewStatus = PartnerReviewStatus.IN_PROGRESS;
    approval.p2ReviewStatus = PartnerReviewStatus.IN_REVIEW;
  } else {
    approval.p1ReviewStatus = PartnerReviewStatus.IN_REVIEW;
    approval.p2ReviewStatus = PartnerReviewStatus.IN_PROGRESS;
  }
  approval.mutualApprovalAndSnapshot = MutualApprovalStatus.PENDING;

  approval.disapprovedBy = new Types.ObjectId(actorId);
  approval.disapprovedAt = now;
  approval.disapprovalReason = reason || null;

  const action = isOwner
    ? 'Primary Applicant — Requested Further Changes'
    : 'Secondary Applicant — Requested Changes';

  approval.reviewTimeline.push({
    action,
    actor: new Types.ObjectId(actorId),
    actorRole: isOwner ? 'PRIMARY' : 'SECONDARY',
    p1Status: approval.p1ReviewStatus,
    p2Status: approval.p2ReviewStatus,
    mutualStatus: MutualApprovalStatus.PENDING,
    timestamp: now,
    notes: reason || null,
  } as ReviewTimelineEntry);

  c.markModified('approval');
  await c.save();

  // Corrections requested: the partner who sent the information is told the
  // reviewer is making changes. "Make Changes" hands editing to the reviewer,
  // so the note about what changed comes with the resubmission
  // (submitJointInformationForReview); a reason given here is included.
  try {
    const populated = await this.caseModel.findById(c._id).populate('owner invitedUser').lean().exec();
    const caseIdDisplay = (c as any).caseNumber || c._id.toString();

    const rejector = isOwner ? populated?.owner : populated?.invitedUser;
    const recipient = isOwner ? populated?.invitedUser : populated?.owner;

    const rejectorName = (rejector as any)?.firstName || 'Your partner';
    const recipientName = (recipient as any)?.firstName || 'there';
    const recipientEmail = (recipient as any)?.email;

    if (recipientEmail) {
      await this.mailService.sendPartnerMakingChanges(
        recipientEmail,
        recipientName,
        rejectorName,
        caseIdDisplay,
        this.mailService.appUrl(CLIENT_PATHS.dashboard),
        reason,
      );
    }
  } catch (err) {
    console.error('Failed to send partner making changes email', err);
  }

  this.recordAudit({
    caseId: c._id,
    userId: actorId,
    action: AuditAction.CHANGES_REQUESTED,
    stage: 'Partner review',
    userRole: isOwner ? 'PRIMARY' : 'SECONDARY',
    notes: reason ? `${action} — ${reason}` : action,
  });

  await this.notifyOtherPartner(c, actorId, NotificationType.CHANGES_REQUESTED, reason);

  return c;
}

  async unlockCase(caseId: string, actorId: string): Promise<CaseDocument> {
    if (!Types.ObjectId.isValid(caseId)) {
      throw new BadRequestException('Invalid case id');
    }

    const c = await this.caseModel.findById(caseId);

    if (!c) {
      throw new NotFoundException('Case not found');
    }

    const sections = [
      'myInformation',
      'partnerInformation',
      'jointInformation',
      'independentLegalAdvice',
    ];

    c.fullyLocked = false;

    c.fullyLockedBy = null;
    c.fullyLockedAt = null;

    const now = new Date();

    for (const section of sections) {
      const s = this.ensureSectionStatus(c, section);

      s.locked = false;
      s.lockedBy = null;
      s.lockedAt = null;

      s.unlockedBy = new Types.ObjectId(actorId);

      s.unlockedAt = now;
    }

    if (c.preQuestionnaireUser1) {
      c.preQuestionnaireUser1.locked = false;
    }

    if (c.preQuestionnaireUser2) {
      c.preQuestionnaireUser2.locked = false;
    }

    await c.save();

    this.recordAudit({
      caseId: c._id,
      userId: actorId,
      action: AuditAction.STATUS_CHANGED,
      stage: 'Case unlocked',
      notes: 'Every section unlocked for editing',
      changedFields: { fullyLocked: { old: true, new: false } },
    });

    return c;
  }

  async updatePreQuestionnaire(
    caseId: string,
    updatePatch: any,
  ): Promise<CaseDocument> {
    if (!Types.ObjectId.isValid(caseId))
      throw new BadRequestException('Invalid case id');
    const updated = await this.caseModel
      .findByIdAndUpdate(caseId, { $set: updatePatch }, { new: true })
      .exec();
    if (!updated) throw new NotFoundException('Case not found');
    return updated;
  }
  /**
   * The independent-legal-advice stage opens only once both partners have
   * confirmed the agreement and the case manager has approved it — the same
   * moment the case manager approves it (status CM_APPROVED).
   */
  private assertPreLawyerStageOpen(c: CaseDocument) {
    const a: any = c.approval ?? {};
    const handshakeDone = Boolean(a.user1Approved && a.user2Approved);

    if (!handshakeDone) {
      throw new ForbiddenException(
        'Both partners must confirm the agreement before this step opens',
      );
    }
    if (!a.caseManagerApproved) {
      throw new ForbiddenException(
        'Your case manager has not approved the case yet',
      );
    }
  }

  /** Resolve which of the two pre-questionnaire slots belongs to the actor. */
  private preQuestionnaireSlotFor(
    c: CaseDocument,
    actorId: string,
  ): 'preQuestionnaireUser1' | 'preQuestionnaireUser2' {
    if (!Types.ObjectId.isValid(actorId))
      throw new BadRequestException('Invalid actor id');
    const actorObjId = new Types.ObjectId(actorId);

    const ownerId = (c.owner as any)?._id ?? c.owner;
    const invitedId = (c.invitedUser as any)?._id ?? c.invitedUser;

    if (ownerId && actorObjId.equals(ownerId)) return 'preQuestionnaireUser1';
    if (invitedId && actorObjId.equals(invitedId))
      return 'preQuestionnaireUser2';

    throw new ForbiddenException('Actor not part of this case');
  }

  /**
   * Autosave: keeps a partner's unfinished answers so they can come back to
   * them. Never submits, and refused once the questionnaire is submitted or
   * locked. Only the partner's own slot is written.
   */
  async savePreQuestionnaireDraft(
    caseId: string,
    actorId: string,
    data: { responses?: Record<string, any> },
  ): Promise<{ draftSavedAt: Date }> {
    if (!Types.ObjectId.isValid(caseId))
      throw new BadRequestException('Invalid case id');
    const responses = data?.responses;
    if (!responses || typeof responses !== 'object' || Array.isArray(responses))
      throw new BadRequestException('Responses must be an object');

    const c = await this.caseModel.findById(caseId).exec();
    if (!c) throw new NotFoundException('Case not found');
    this.assertPreLawyerStageOpen(c);

    const slot = this.preQuestionnaireSlotFor(c, actorId);
    if (!c[slot]) c[slot] = this.makeEmptyPreQuestionnaire() as any;
    const entry = c[slot];
    if (entry.locked)
      throw new ForbiddenException('Your pre-lawyer questionnaire has been locked');
    if (entry.submitted)
      throw new ForbiddenException('You have already submitted your pre-lawyer questionnaire');

    const now = new Date();
    entry.responses = responses;
    entry.draftSavedAt = now;
    c.markModified(slot);
    await c.save();
    return { draftSavedAt: now };
  }

  // submitPreQuestionnaire
  async submitPreQuestionnaire(
    caseId: string,
    actorId: string,
    data: { answers?: string[]; responses?: Record<string, any> },
  ): Promise<CaseDocument> {
    if (!Types.ObjectId.isValid(caseId))
      throw new BadRequestException('Invalid case id');

    const answers = data?.answers;
    if (answers !== undefined && !Array.isArray(answers))
      throw new BadRequestException('Answers must be an array');

    const responses = data?.responses;
    if (
      responses !== undefined &&
      (typeof responses !== 'object' || Array.isArray(responses) || !responses)
    )
      throw new BadRequestException('Responses must be an object');

    const c = await this.caseModel.findById(caseId).exec();
    if (!c) throw new NotFoundException('Case not found');

    this.assertPreLawyerStageOpen(c);

    const slot = this.preQuestionnaireSlotFor(c, actorId);
    const actorObjId = new Types.ObjectId(actorId);
    const isOwner = slot === 'preQuestionnaireUser1';

    if (!c[slot]) c[slot] = this.makeEmptyPreQuestionnaire() as any;

    const entry = c[slot];
    if (entry.locked) {
      throw new ForbiddenException(
        'Your pre-lawyer questionnaire has been locked',
      );
    }
    // Each partner submits once. The slot only reopens when the case manager
    // resets it (moving the case back to Paid clears `submitted`).
    if (entry.submitted) {
      throw new ForbiddenException(
        'You have already submitted your pre-lawyer questionnaire',
      );
    }

    const now = new Date();
    entry.answers = answers ?? entry.answers ?? [];
    entry.responses = responses ?? entry.responses ?? {};
    entry.submitted = true;
    entry.submittedBy = actorObjId;
    entry.submittedAt = now;
    if (!entry.draftSavedAt) entry.draftSavedAt = now;
    c.markModified(slot);

    await c.save();

    // EM-011 / EM-012: the partner who submitted is thanked and asked to
    // select their lawyer (or told their part is done if they already have).
    // Only that partner: the other one is not emailed about it.
    try {
      const me = await this.userModel
        .findById(actorId)
        .select('email firstName')
        .lean()
        .exec();
      const myEmail = (me as any)?.email;
      if (myEmail) {
        const chosen = entry.selectedLawyer
          ? await this.lawyerModel.findById(entry.selectedLawyer).select('name').lean().exec()
          : null;
        await this.mailService.sendPreLawyerQuestionnaireCompleted(myEmail, {
          firstName: (me as any)?.firstName,
          caseId: c.caseNumber ?? String(c._id),
          chosenLawyer: (chosen as any)?.name ?? null,
        });
      }
    } catch (err) {
      console.error(
        `Failed to send the pre-lawyer questionnaire email for case ${c.caseNumber ?? c._id}`,
        err,
      );
    }

    // complete transition if both submitted
    const p1Submitted = !!(
      c.preQuestionnaireUser1 && c.preQuestionnaireUser1.submitted
    );
    const p2Submitted = !!(
      c.preQuestionnaireUser2 && c.preQuestionnaireUser2.submitted
    );
    // The pre-lawyer stage is complete only when both partners have submitted
    // the questionnaire AND each has chosen a solicitor; until then the case
    // stays where it is (Lawyer Assignment Pending on the CM dashboard).
    // Choosing the last solicitor completes it too (selectLawyerForCase).
    if (p1Submitted && p2Submitted && this.bothSolicitorsChosen(c)) {
      c.workflowStatus = CaseWorkflowStatus.PRE_LAWYER_COMPLETED;
      await c.save();

      // EM-010: both partners are told the stage is done (each with the
      // name of their own lawyer).
      await this.notifyCoupleBothLawyersChosen(c);

      // Tell the case manager the case is ready for the lawyer stage (this
      // used to resend the "new case in review" email to every case manager).
      await this.notifyCaseManagerPreLawyerCompleted(c);
    }

    this.recordAudit({
      caseId: c._id,
      userId: actorId,
      action: AuditAction.FORM_SUBMITTED,
      module: AuditModuleName.FORM,
      stage: 'Pre-lawyer questionnaire',
      userRole: isOwner ? 'PRIMARY' : 'SECONDARY',
      notes: `${isOwner ? 'Primary' : 'Secondary'} applicant submitted their pre-lawyer questionnaire`,
    });

    return c;
  }

  /**
   * Record the solicitor one partner has chosen for their independent legal
   * advice. Each party must instruct their own solicitor, so the two slots
   * cannot hold the same lawyer.
   */
  /**
   * EM-010: both pre-lawyer questionnaires are in and both lawyers chosen.
   * Each partner is told the name of their own lawyer.
   */
  private async notifyCoupleBothLawyersChosen(c: CaseDocument) {
    try {
      const { p1, p2 } = caseLawyerIds(c);
      const lawyers = await this.lawyerModel
        .find({ _id: { $in: [p1, p2].filter(Boolean) } })
        .select('name')
        .lean()
        .exec();
      const nameOf = (id: any) =>
        id ? (lawyers.find((l: any) => String(l._id) === String(id)) as any)?.name ?? null : null;
      await this.mailService.sendFirstPhaseCompletedForCase(c, { p1: nameOf(p1), p2: nameOf(p2) });
    } catch (err) {
      console.error(
        `Failed to send the lawyers chosen email for case ${c.caseNumber ?? c._id}`,
        err,
      );
    }
  }

  /** Has each partner chosen their own solicitor (or had one assigned)? */
  private bothSolicitorsChosen(c: any): boolean {
    const { p1, p2 } = caseLawyerIds(c);
    return Boolean(p1 && p2);
  }

  /**
   * A partner chooses their solicitor and, in the same step, introduces
   * themselves: the note goes to the lawyer inside the "you have been
   * selected" email. The choice is final for the partner; only the case
   * manager can change it afterwards (CaseManagerService.reassignLawyer).
   *
   * `messageSent` in the result is null without a note, otherwise whether the
   * email carrying it reached the mail service.
   */
  async selectLawyerForCase(
    caseId: string,
    actorId: string,
    lawyerId: string,
    message?: string | null,
  ): Promise<any> {
    if (!Types.ObjectId.isValid(caseId))
      throw new BadRequestException('Invalid case id');
    if (!lawyerId || !Types.ObjectId.isValid(lawyerId))
      throw new BadRequestException('Invalid lawyer id');
    const note = typeof message === 'string' ? message.trim().slice(0, 2000) : '';

    const c = await this.caseModel.findById(caseId).exec();
    if (!c) throw new NotFoundException('Case not found');

    this.assertPreLawyerStageOpen(c);

    const slot = this.preQuestionnaireSlotFor(c, actorId);
    const otherSlot =
      slot === 'preQuestionnaireUser1'
        ? 'preQuestionnaireUser2'
        : 'preQuestionnaireUser1';

    // One solicitor per partner, and the partner cannot switch: a second,
    // different choice is refused. The same one again changes nothing.
    const mine = caseLawyerIds(c as any)[slot === 'preQuestionnaireUser1' ? 'p1' : 'p2'];
    if (mine === lawyerId) {
      return { ...this.plainCase((await this.findById(caseId, true)) ?? c), messageSent: null };
    }
    if (mine) throw new ForbiddenException(LAWYER_CHOICE_FINAL);

    const lawyer = await this.lawyerModel.findById(lawyerId).lean().exec();
    if (!lawyer) throw new NotFoundException('Lawyer not found');
    if (lawyer.status && lawyer.status !== 'available') {
      throw new BadRequestException(
        'That solicitor is not currently accepting new clients',
      );
    }

    const otherChoice = c[otherSlot]?.selectedLawyer;
    if (otherChoice && otherChoice.toString() === lawyerId) {
      throw new BadRequestException(
        'Your partner has already chosen this solicitor. Each of you must instruct a different, independent solicitor.',
      );
    }
    // Not only a different solicitor: one from a different firm.
    const { p1: lawyerP1, p2: lawyerP2 } = caseLawyerIds(c as any);
    await assertDifferentFirm(
      this.lawyerModel,
      lawyer,
      slot === 'preQuestionnaireUser1' ? lawyerP2 : lawyerP1,
      SAME_FIRM_FOR_COUPLE,
    );

    if (!c[slot]) c[slot] = this.makeEmptyPreQuestionnaire() as any;

    const entry = c[slot];
    if (entry.locked) {
      throw new ForbiddenException('Your solicitor choice has been locked');
    }

    // Claimed in one atomic update, so two tabs or a double click cannot each
    // record a different solicitor: only the first finds the slot still empty.
    const selectedAt = new Date();
    const claimed = await this.caseModel.updateOne(
      { _id: c._id, [`${slot}.selectedLawyer`]: null },
      {
        $set: {
          [`${slot}.selectedLawyer`]: new Types.ObjectId(lawyerId),
          [`${slot}.selectedAt`]: selectedAt,
        },
      },
    );
    if (!claimed.modifiedCount) throw new ForbiddenException(LAWYER_CHOICE_FINAL);

    entry.selectedLawyer = new Types.ObjectId(lawyerId);
    entry.selectedAt = selectedAt;
    c.markModified(slot);

    // Last piece of the pre-lawyer stage: both questionnaires were already in.
    const advanced =
      Boolean(c.preQuestionnaireUser1?.submitted && c.preQuestionnaireUser2?.submitted) &&
      this.bothSolicitorsChosen(c) &&
      c.workflowStatus !== CaseWorkflowStatus.PRE_LAWYER_COMPLETED;
    if (advanced) c.workflowStatus = CaseWorkflowStatus.PRE_LAWYER_COMPLETED;

    await c.save();

    // The lawyer gets the case notes with the partner's introduction, the
    // partner who chose a confirmation, and the other partner a short note.
    let lawyerNotified = false;
    try {
      const chosen = await this.lawyerModel
        .findById(lawyerId)
        .populate('company', 'name vatStatus')
        .lean()
        .exec();
      const side = slot === 'preQuestionnaireUser1' ? 'P1' : 'P2';
      const ids = caseLawyerIds(c);
      lawyerNotified = await this.mailService.sendLawyerSelected(c, {
        side,
        lawyer: (chosen ?? lawyer) as any,
        questionnaireDone: !!entry.submitted,
        otherHasChosen: Boolean(side === 'P1' ? ids.p2 : ids.p1),
        service: priceFor(c.agreementType)?.name ?? null,
        message: note || null,
      });
    } catch (err) {
      console.error(
        `Failed to send the lawyer selected emails for case ${c.caseNumber ?? c._id}`,
        err,
      );
    }

    // Same notice the questionnaire submit sends when it completes the stage.
    if (advanced) {
      await this.notifyCoupleBothLawyersChosen(c);
      await this.notifyCaseManagerPreLawyerCompleted(c);
    }

    this.recordAudit({
      caseId: c._id,
      userId: actorId,
      action: AuditAction.LAWYER_SELECTED,
      stage: 'Lawyer selection',
      entityType: 'Lawyer',
      entityId: lawyerId,
      userRole: slot === 'preQuestionnaireUser1' ? 'PRIMARY' : 'SECONDARY',
      notes: `Chose ${(lawyer as any).name ?? 'a solicitor'}${note ? ' and sent them an introduction' : ''}`,
      changedFields: {
        selectedLawyer: { old: null, new: lawyerId },
      },
    });

    return {
      ...this.plainCase((await this.findById(caseId, true)) ?? c),
      messageSent: note ? lawyerNotified : null,
    };
  }

  /** A case document as a plain object, so fields can be added to a response. */
  private plainCase(doc: any): Record<string, any> {
    return typeof doc?.toObject === 'function' ? doc.toObject() : { ...(doc ?? {}) };
  }

  /**
   * The case, side and lawyer a message would go to, with the same checks as
   * sending it: a partner writes to their own lawyer, staff choose whose.
   */
  private async lawyerMessageTarget(
    caseId: string,
    actor: { id: string; role?: string },
    requestedSide?: 'P1' | 'P2',
  ) {
    if (!Types.ObjectId.isValid(caseId))
      throw new BadRequestException('Invalid case id');

    const c = await this.caseModel.findById(caseId).exec();
    if (!c) throw new NotFoundException('Case not found');

    const staff = isStaffRole(actor.role);
    let side: 'P1' | 'P2';
    if (staff) {
      assertCmMayAct(c, actor, 'casework');
      if (!requestedSide)
        throw new BadRequestException("Choose which partner's lawyer to write to");
      side = requestedSide;
    } else {
      // Throws unless they are a partner on this case.
      side =
        this.preQuestionnaireSlotFor(c, actor.id) === 'preQuestionnaireUser1'
          ? 'P1'
          : 'P2';
    }

    if (
      c.workflowStatus === CaseWorkflowStatus.ARCHIVED ||
      c.workflowStatus === CaseWorkflowStatus.CANCELLED
    ) {
      throw new BadRequestException('This case is closed');
    }

    const ids = caseLawyerIds(c);
    const lawyerId = side === 'P1' ? ids.p1 : ids.p2;
    if (!lawyerId) {
      throw new BadRequestException(
        staff
          ? 'This partner has no lawyer yet'
          : 'Choose your lawyer before sending a message',
      );
    }
    const lawyer = await this.lawyerModel.findById(lawyerId).lean().exec();
    if (!lawyer) throw new NotFoundException('Lawyer not found');
    return { c, side, staff, lawyerId, lawyer };
  }

  /**
   * Who a message to this lawyer will be emailed to: the lawyer and the
   * firm's client contact, so the sender sees the addresses before sending.
   */
  async lawyerMessageRecipients(
    caseId: string,
    actor: { id: string; role?: string },
    requestedSide?: 'P1' | 'P2',
  ) {
    const { lawyer } = await this.lawyerMessageTarget(caseId, actor, requestedSide);
    return { recipients: this.mailService.lawyerRecipients(lawyer) };
  }

  /**
   * Emails a message to the lawyer acting for one partner. A partner can only
   * write to their own lawyer; a case manager (on a case assigned to them) or
   * an admin chooses whose. The lawyer's reply goes to the sender.
   */
  async messageLawyer(
    caseId: string,
    actor: { id: string; role?: string },
    data: { message: string; side?: 'P1' | 'P2' },
  ): Promise<{ message: string }> {
    if (!Types.ObjectId.isValid(caseId))
      throw new BadRequestException('Invalid case id');

    const { c, side, staff, lawyerId, lawyer } = await this.lawyerMessageTarget(caseId, actor, data.side);

    // Unlike the automatic emails, a failure is reported: the sender must not
    // think the lawyer has read something that never reached them.
    let sent = false;
    try {
      sent = await this.mailService.sendLawyerMessage(c, {
        side,
        lawyer: lawyer as any,
        senderId: actor.id,
        fromStaff: staff,
        message: data.message,
      });
    } catch (err) {
      console.error(
        `Failed to send the message to the lawyer for case ${c.caseNumber ?? c._id}`,
        err,
      );
      throw new ServiceUnavailableException(
        "Your message couldn't be sent. Please try again in a few minutes.",
      );
    }
    if (!sent) {
      throw new BadRequestException(
        'This lawyer has no email address on file, so the message was not sent',
      );
    }

    // That it was sent, never what it said: the audit trail is read by more
    // people than the lawyer it was written to.
    this.recordAudit({
      caseId: c._id,
      userId: actor.id,
      action: AuditAction.EMAIL_SENT,
      stage: 'Message to lawyer',
      entityType: 'Lawyer',
      entityId: lawyerId,
      userRole: staff ? actor.role : side === 'P1' ? 'PRIMARY' : 'SECONDARY',
      notes: `Sent a message to ${(lawyer as any).name ?? 'the lawyer'} (${side === 'P1' ? 'Partner 1' : 'Partner 2'}'s lawyer)`,
    });

    return { message: 'Message sent' };
  }

  async setInviteCredentials(
    caseId: string,
    creds: { email: string; password: string; createdAt: Date },
  ) {
    if (!Types.ObjectId.isValid(caseId))
      throw new BadRequestException('Invalid case id');
    return this.caseModel
      .findByIdAndUpdate(
        caseId,
        { inviteCredentials: creds },
        { new: true, useFindAndModify: false },
      )
      .exec();
  }

  // Unlinks the partner from the case and clears what they entered, so the
  // owner can invite someone (including the same person) again. The case, its
  // Case ID and the owner's own answers are untouched.
  private async clearPartnerFromCase(caseId: string): Promise<void> {
    const updated = await this.caseModel.findByIdAndUpdate(
      caseId,
      {
        $set: {
          invitedUser: null,
          invitedEmail: null,
          partnerInvited: false,
          inviteToken: null,
          inviteTokenExpires: null,
          partnerInviteDetails: {},

          partnerInformation: {},
          'status.partnerInformation.submitted': false,
          'status.partnerInformation.submittedBy': null,
          'status.partnerInformation.submittedAt': null,

          preQuestionnaireUser2: this.makeEmptyPreQuestionnaire(),
          'approval.user2Approved': false,
          'approval.user2ApprovedAt': null,
          'approval.p2ReviewStatus': PartnerReviewStatus.IN_PROGRESS,
        },
      },
      { new: true },
    );

    if (!updated) {
      throw new NotFoundException('Case not found');
    }
  }

  // Removes the partner from a case. Allowed for the case owner (early
  // stages only), Case Managers and Admins. The partner's account is NOT
  // deleted: it is released so they can accept a fresh invitation (or start
  // their own matter). Their answers are snapshotted before being cleared.
  async removePartner(
    caseId: string,
    actor: { id: string; role?: string },
    reason?: string,
    opts: { notify?: boolean } = {},
  ) {
    if (!Types.ObjectId.isValid(caseId)) {
      throw new BadRequestException('Invalid case id');
    }
    const c = await this.caseModel.findById(caseId);
    if (!c) throw new NotFoundException('Case not found');

    const privileged = this.isPrivilegedRole(actor.role);
    if (!privileged && c.owner.toString() !== actor.id) {
      throw new ForbiddenException(
        'Only the case owner, a case manager or an admin can remove the partner',
      );
    }
    this.assertCaseManagerMayRemovePartner(c, actor);
    if (!c.invitedUser) {
      throw new BadRequestException('No partner is linked to this case');
    }
    if (
      [
        CaseWorkflowStatus.COMPLETED,
        CaseWorkflowStatus.ARCHIVED,
        CaseWorkflowStatus.CANCELLED,
      ].includes(c.workflowStatus)
    ) {
      throw new BadRequestException(
        'The partner cannot be removed from a closed case',
      );
    }
    if (
      !privileged &&
      ![CaseWorkflowStatus.NOT_PAID, CaseWorkflowStatus.DRAFT].includes(
        c.workflowStatus,
      )
    ) {
      throw new ForbiddenException(
        'Your case is already under review. Please ask your case manager to remove your partner.',
      );
    }

    const partnerId = c.invitedUser;
    const [partner, owner] = await Promise.all([
      this.userModel.findById(partnerId).select('email firstName').lean().exec(),
      this.userModel.findById(c.owner).select('email firstName').lean().exec(),
    ]);

    // Keep the partner's answers before they are cleared.
    await this.createQuestionnaireBackup(caseId, actor.id);
    await this.clearPartnerFromCase(caseId);

    // Past the early stages the case holds work that depended on this partner
    // (joint answers, approvals, lawyer assignments, locks). Leaving it where
    // it was would strand the next partner in a locked, half-finished case.
    const previousStatus = c.workflowStatus;
    const returnedToDraft = ![
      CaseWorkflowStatus.NOT_PAID,
      CaseWorkflowStatus.DRAFT,
    ].includes(previousStatus);
    if (returnedToDraft) await this.returnCaseToDraft(c, actor.id);

    await this.userModel.updateOne(
      { _id: partnerId, inviteCaseId: c._id },
      { $set: { endUserType: 'user1', invitedBy: null, inviteCaseId: null } },
    );
    await this.userModel.updateOne(
      { _id: c.owner },
      { $set: { invitedUser: null } },
    );
    await this.partnerInvites.markRemoved(caseId, actor.id, reason);
    await this.audit(
      c._id,
      actor.id,
      'PARTNER_REMOVED',
      reason?.trim() || undefined,
      { oldValue: { partnerId, partnerEmail: partner?.email ?? null } },
    );

    const caseLabel = c.caseNumber ?? String(c._id);
    const note = (to?: string | null, text?: string) =>
      to && text
        ? this.mailService
            .sendMail(to, `Update to case ${caseLabel}`, text)
            .catch((err) =>
              console.error('Failed to send partner removal email', err),
            )
        : Promise.resolve();
    if (opts.notify !== false) {
      await Promise.all([
        note(
          partner?.email,
          `Hi ${partner?.firstName || 'there'},\n\nYou have been removed from case ${caseLabel}. Your account has not been deleted. You can sign in at any time to start your own matter or accept a new invitation.\n\nLet's Prenup`,
        ),
        note(
          owner?.email,
          `Hi ${owner?.firstName || 'there'},\n\nYour partner has been removed from case ${caseLabel}.${returnedToDraft ? ' The case has been returned to Draft so it can be completed again with a new partner.' : ''} You can now invite a partner again from your dashboard.\n\nLet's Prenup`,
        ),
      ]);
    }

    return {
      message: 'Partner removed successfully',
      returnedToDraft,
      previousStatus,
    };
  }

  /**
   * A case manager may remove (or delete) Partner 2 only until they approve
   * the case, and only on a case that is theirs or not yet assigned. After
   * approval only an admin can.
   */
  private assertCaseManagerMayRemovePartner(c: any, actor: { id: string; role?: string }) {
    if (actor.role !== 'case_manager') return;
    assertNotAnotherCasesManager(c, actor);
    const approved =
      Boolean(c.cmApproved || c.approval?.caseManagerApproved) ||
      ![
        CaseWorkflowStatus.NOT_PAID,
        CaseWorkflowStatus.DRAFT,
        CaseWorkflowStatus.COUPLE_SUBMITTED,
      ].includes(c.workflowStatus);
    if (approved) {
      throw new ForbiddenException(
        'This case has been approved by the case manager, so only an admin can remove the partner now.',
      );
    }
  }

  // Puts a case back to Draft after its partner was removed: unlocks it and
  // clears everything that needed both partners (joint answers, approvals,
  // lawyer assignments). The owner's own answers, the payment and the Case ID
  // are untouched; a snapshot was already taken by the caller.
  private async returnCaseToDraft(c: CaseDocument, actorId: string) {
    const sections = [
      'myInformation',
      'partnerInformation',
      'jointInformation',
      'independentLegalAdvice',
    ];
    const set: Record<string, any> = {
      workflowStatus: CaseWorkflowStatus.DRAFT,
      cmApproved: false,
      cmApprovedAt: null,
      cmApprovedBy: null,
      cmReturnReason: 'The partner was removed, so the case was returned to Draft.',
      fullyLocked: false,
      fullyLockedBy: null,
      fullyLockedAt: null,
      assignedLawyerP1: null,
      assignedLawyerP2: null,
      lawyersAssignedAt: null,
      lawyersAssignedBy: null,
      'preQuestionnaireUser1.locked': false,
      'approval.user1Approved': false,
      'approval.user1ApprovedAt': null,
      'approval.p1ReviewStatus': PartnerReviewStatus.IN_PROGRESS,
      'approval.mutualApprovalAndSnapshot': MutualApprovalStatus.PENDING,
      'approval.mutualApprovalCompletedAt': null,
      'approval.snapshotData': null,
      'approval.disapprovedBy': null,
      'approval.disapprovedAt': null,
      'approval.disapprovalReason': null,
      'approval.lawyerApproved': false,
      'approval.lawyerApprovedAt': null,
      'approval.approvedLawyer': null,
      'approval.caseManagerApproved': false,
      'approval.caseManagerApprovedAt': null,
      'approval.approvedBy': null,
    };
    for (const s of sections) {
      set[`status.${s}.locked`] = false;
      set[`status.${s}.lockedBy`] = null;
      set[`status.${s}.lockedAt`] = null;
    }
    // Joint work and legal advice needed both people.
    for (const s of ['jointInformation', 'independentLegalAdvice']) {
      set[`status.${s}.submitted`] = false;
      set[`status.${s}.submittedBy`] = null;
      set[`status.${s}.submittedAt`] = null;
    }

    await this.caseModel.updateOne({ _id: c._id }, { $set: set });
    await this.audit(
      c._id,
      actorId,
      'CASE_RETURNED_TO_DRAFT',
      'The partner was removed',
      {
        oldValue: {
          workflowStatus: c.workflowStatus,
          assignedLawyerP1: c.assignedLawyerP1 ?? null,
          assignedLawyerP2: c.assignedLawyerP2 ?? null,
        },
        newValue: { workflowStatus: CaseWorkflowStatus.DRAFT },
      },
    );
  }

  // ---------------------------------------------------------------------
  // Deleting the invited partner's account (staff only)
  // ---------------------------------------------------------------------

  // The account behind the invited partner: the person who joined, or the
  // account that owns the address a still-open invitation was sent to.
  private async findInviteeAccount(c: CaseDocument) {
    if (c.invitedUser) {
      const user = await this.userModel.findById(c.invitedUser);
      return { user, joined: true };
    }
    const invite = await this.partnerInvites.latest(c._id);
    const open =
      invite &&
      [
        PartnerInviteStatus.PENDING,
        PartnerInviteStatus.OPENED,
        PartnerInviteStatus.EXPIRED,
      ].includes(invite.status);
    if (!open) return { user: null, joined: false };
    const user = await this.userModel.findOne({
      email: invite.invitee.email,
      active: { $ne: false },
    });
    return { user, joined: false };
  }

  // Reasons an account must not be deleted by this action. Anything holding
  // data, money or another couple is left for a person to resolve.
  private async accountDeletionBlockers(c: CaseDocument, user: UserDocument) {
    const blockers: { code: string; message: string; reasons?: string[]; cases?: string[] }[] = [];

    if (user.role !== 'end_user') {
      blockers.push({ code: 'NOT_A_CLIENT', message: 'This is not a client account, so it cannot be deleted here.' });
    }
    if (String(user._id) === String(c.owner)) {
      blockers.push({ code: 'IS_OWNER', message: "This is the case owner's account, so it cannot be deleted here." });
    }

    const joinedElsewhere = await this.caseModel.exists({
      invitedUser: user._id,
      _id: { $ne: c._id },
    });
    const ownsCouple = await this.caseModel.exists({
      owner: user._id,
      invitedUser: { $ne: null },
      abandonedAt: null,
      _id: { $ne: c._id },
    });
    if (joinedElsewhere || ownsCouple) {
      blockers.push({
        code: 'LINKED_ELSEWHERE',
        message: "This account is part of another couple's case, so it cannot be deleted here.",
      });
    }

    const own = await this.ownOpenCases(user, c._id);
    const meaningful = own
      .map((oc) => ({ oc, ...this.assessCase(oc, user) }))
      .filter((a) => a.meaningful);
    if (meaningful.length) {
      blockers.push({
        code: 'HAS_CASE_DATA',
        message:
          'This account has its own case with information or a payment. Review the link instead (approve or reject it); nothing is deleted automatically.',
        reasons: [...new Set(meaningful.flatMap((a) => a.reasons))],
        cases: meaningful.map((a) => a.oc.caseNumber ?? String(a.oc._id)),
      });
    }
    return blockers;
  }

  // What staff see in the partner panel about the invited person's account.
  async describeInviteeAccount(caseId: string) {
    if (!Types.ObjectId.isValid(caseId)) return null;
    const c = await this.caseModel.findById(caseId);
    if (!c || this.isSetAside(c)) return null;

    const { user, joined } = await this.findInviteeAccount(c);
    if (!user) return null;

    const blockers = await this.accountDeletionBlockers(c, user);
    return {
      exists: true,
      joined,
      email: user.email,
      name: [user.firstName, user.lastName].filter(Boolean).join(' ') || null,
      deletable: blockers.length === 0,
      blockers,
    };
  }

  // Staff delete the invited partner's account so that person can register
  // through a fresh invitation and join. The record is deactivated and its
  // email aliased (the convention in the deletion guide), never erased, so
  // audit trails and the owner's case stay intact. Refused for any account
  // that holds data, a payment or a place in another couple's case.
  async deleteInviteeAccount(
    caseId: string,
    actor: { id: string; role?: string },
    dto: { confirmEmail: string; reason?: string; resendInvite?: boolean },
  ) {
    if (!this.isPrivilegedRole(actor.role)) {
      throw new ForbiddenException('Only a case manager or an admin can delete a partner account');
    }
    if (!Types.ObjectId.isValid(caseId)) {
      throw new BadRequestException('Invalid case id');
    }
    const c = await this.caseModel.findById(caseId);
    if (!c) throw new NotFoundException('Case not found');
    if (
      this.isSetAside(c) ||
      [CaseWorkflowStatus.COMPLETED, CaseWorkflowStatus.ARCHIVED].includes(c.workflowStatus)
    ) {
      throw new BadRequestException('The partner account cannot be deleted on a closed case');
    }
    this.assertCaseManagerMayRemovePartner(c, actor);

    const { user, joined } = await this.findInviteeAccount(c);
    if (!user) {
      throw new BadRequestException('No account exists for the invited partner');
    }
    if ((dto.confirmEmail ?? '').trim().toLowerCase() !== user.email.toLowerCase()) {
      throw new BadRequestException('The email you typed does not match this account');
    }

    const blockers = await this.accountDeletionBlockers(c, user);
    if (blockers.length) {
      throw new ConflictException({
        code: `ACCOUNT_${blockers[0].code}`,
        message: blockers[0].message,
        reasons: blockers[0].reasons,
        cases: blockers[0].cases,
      });
    }

    const reason = dto.reason?.trim() || undefined;
    const originalEmail = user.email;
    const invite = await this.partnerInvites.latest(c._id);
    const invitee = invite?.invitee;

    // 1. If they had joined, unlink them first (backup, reset, audit) without
    //    the "your account was not deleted" email, which would now be untrue.
    if (joined) {
      await this.removePartner(caseId, actor, reason ?? 'Partner account deleted', { notify: false });
    }

    // 2. Their own unused draft is set aside (kept, with its Case ID).
    const own = await this.ownOpenCases(user, c._id);
    for (const oc of own) {
      await this.setCaseAside(oc, actor.id, c._id, 'Account deleted by staff');
    }

    // 3. Deactivate and alias the account so the address is free to register again.
    await this.userModel.updateOne(
      { _id: user._id },
      {
        $set: {
          active: false,
          deactivatedAt: new Date(),
          originalEmail,
          email: `${originalEmail}__deactivated_${Date.now()}`,
          resetPasswordToken: null,
          resetPasswordExpires: null,
          emailVerificationOtp: null,
          emailVerificationOtpExpires: null,
          inviteCaseId: null,
          invitedBy: null,
          invitedUser: null,
        },
      },
    );

    // 4. One partner per person: withdraw every other invitation to them or from them.
    await this.partnerInvites.revokeOutstanding({
      email: originalEmail,
      ownCaseIds: own.map((o) => o._id),
      exceptCaseId: c._id,
    });

    // 4b. This case's own invitation goes too, so the owner's dashboard and
    //     profile no longer show a partner or a pending invite to the deleted
    //     account. (A partner who had joined was cleared by removePartner; one
    //     who had not still had the case's invite fields set.)
    await this.partnerInvites.revokeForCase(c._id);
    await this.caseModel.updateOne(
      { _id: c._id },
      {
        $set: {
          invitedUser: null,
          invitedEmail: null,
          partnerInvited: false,
          inviteToken: null,
          inviteTokenExpires: null,
          partnerInviteDetails: {},
        },
      },
    );
    await this.userModel.updateOne({ _id: c.owner }, { $set: { invitedUser: null } });

    await this.audit(c._id, actor.id, 'PARTNER_ACCOUNT_DELETED', reason, {
      oldValue: { partnerId: user._id, partnerEmail: originalEmail, wasLinked: joined },
    });

    // 5. A fresh invitation, so they can register and join. Because the address
    //    no longer has an account it is a registration link.
    let inviteSent = false;
    let inviteError: string | undefined;
    //    Only when asked for: by default the owner invites again themselves.
    if (dto.resendInvite === true && invitee?.email) {
      try {
        await this.invite(caseId, String(c.owner), {
          firstName: invitee.firstName ?? '',
          lastName: invitee.lastName ?? '',
          email: invitee.email,
          mobileNumber: invitee.mobileNumber ?? undefined,
          relationshipStatus: invitee.relationshipStatus ?? undefined,
          targetWeddingDate: invitee.targetWeddingDate ?? undefined,
          personalMessage: invitee.personalMessage ?? undefined,
        } as any);
        inviteSent = true;
      } catch (err) {
        inviteError = (err as Error).message;
        console.error('Failed to send a fresh partner invitation', err);
      }
    }

    // 6. Tell the case owner what happened.
    const owner = await this.userModel.findById(c.owner).select('email firstName').lean().exec();
    if (owner?.email) {
      const caseLabel = c.caseNumber ?? String(c._id);
      await this.mailService
        .sendMail(
          owner.email,
          `Update to case ${caseLabel}`,
          `Hi ${owner.firstName || 'there'},\n\nOur team removed the account linked to your partner invitation (${originalEmail}).${inviteSent ? ` A fresh invitation has been sent to ${invitee?.email}, so your partner can register and join your case.` : ' You can invite your partner again from your dashboard.'}\n\nLet's Prenup`,
        )
        .catch((err) => console.error('Failed to notify the owner about the account deletion', err));
    }

    return {
      message: 'Partner account deleted',
      accountDeleted: true,
      wasLinked: joined,
      setAsideCases: own.map((o) => o.caseNumber ?? String(o._id)),
      inviteSent,
      inviteError,
    };
  }

  private ensureApprovalObj(c: CaseDocument) {
    (c as any).approval = (c as any).approval || {
      user1Approved: false,
      user1ApprovedAt: null,
      user2Approved: false,
      user2ApprovedAt: null,
      p1ReviewStatus: PartnerReviewStatus.IN_PROGRESS,
      p2ReviewStatus: PartnerReviewStatus.IN_PROGRESS,
      mutualApprovalAndSnapshot: MutualApprovalStatus.PENDING,
      mutualApprovalCompletedAt: null,
      reviewTimeline: [],
      snapshotData: null,
      disapprovedBy: null,
      disapprovedAt: null,
      disapprovalReason: null,
      lawyerApproved: false,
      lawyerApprovedAt: null,
      approvedLawyer: null,
      caseManagerApproved: false,
      caseManagerApprovedAt: null,
      approvedBy: null,
    };
    const a = (c as any).approval;
    if (!a.p1ReviewStatus) a.p1ReviewStatus = PartnerReviewStatus.IN_PROGRESS;
    if (!a.p2ReviewStatus) a.p2ReviewStatus = PartnerReviewStatus.IN_PROGRESS;
    if (!a.mutualApprovalAndSnapshot)
      a.mutualApprovalAndSnapshot = MutualApprovalStatus.PENDING;
    if (!a.reviewTimeline) a.reviewTimeline = [];
    return a;
  }


  async approveCaseByManager(
    caseId: string,
    actorId: string,
  ): Promise<CaseDocument> {
    if (!Types.ObjectId.isValid(caseId))
      throw new BadRequestException('Invalid case id');
    const c = await this.caseModel.findById(caseId);
    if (!c) throw new NotFoundException('Case not found');
    const approval = this.ensureApprovalObj(c);
    approval.caseManagerApproved = true;
    approval.caseManagerApprovedAt = new Date();
    (approval as any).approvedBy = new Types.ObjectId(actorId);
    await c.save();
    if (
      approval.user1Approved &&
      approval.user2Approved &&
      approval.caseManagerApproved
    ) {
      // Same status the case manager portal sets (CaseManagerService.approveCase);
      // no lawyer is chosen yet at this point, so not LAWYERS_ASSIGNED.
      c.workflowStatus = CaseWorkflowStatus.CM_APPROVED;
      c.fullyLocked = true;
      await c.save();

      await this.notifyUsersToCompletePreLawyer(c);
    }

    this.recordAudit({
      caseId: c._id,
      userId: actorId,
      action: AuditAction.APPROVED,
      module: AuditModuleName.CASE_MANAGER,
      stage: 'Case manager approval',
      userRole: 'case_manager',
      notes: 'Case approved by the case manager',
      changedFields: {
        'approval.caseManagerApproved': { old: false, new: true },
      },
    });

    return c;
  }
  
  
  async updateCase(
    caseId: string,
    updateData: any,
    userId: string,
    isStaff = false,
  ): Promise<CaseDocument> {
    if (!Types.ObjectId.isValid(caseId)) {
      throw new BadRequestException('Invalid case id');
    }
    const c = await this.caseModel.findById(caseId);
    if (!c) throw new NotFoundException('Case not found');

    if (updateData.priority !== undefined) {
      // Priority is how staff order their work: the couple cannot set it.
      if (!isStaff) {
        throw new ForbiddenException('Only a case manager or an admin can change the priority.');
      }
      const priority = String(updateData.priority).toUpperCase();
      if (!CASE_PRIORITIES.includes(priority)) {
        throw new BadRequestException(`Priority must be one of ${CASE_PRIORITIES.join(', ')}.`);
      }
      c.priority = priority;
    }
    if (updateData.title !== undefined) {
      c.title = updateData.title;
    }
    await c.save();
    return c;
  }

  async assignCaseManager(
    caseId: string,
    managerId: string,
    actorId: string,
    actorRole?: string,
  ): Promise<CaseDocument> {
    if (!Types.ObjectId.isValid(caseId))
      throw new BadRequestException('Invalid case id');

    const c = await this.caseModel.findById(caseId);
    if (!c) throw new NotFoundException('Case not found');

    const previousManager = (c as any).assignedCaseManager
      ? String((c as any).assignedCaseManager)
      : null;

    if (!managerId || managerId === 'unassign') {
      (c as any).assignedCaseManager = null;
      // Recorded in the audit trail, previous and new manager by name, by the
      // case history hook.
      await c.save();
      return c;
    }

    if (!Types.ObjectId.isValid(managerId))
      throw new BadRequestException('Invalid manager id');

    // They are sent this case's emails, so it must be a case manager.
    const isManager = await this.userModel.exists({
      _id: new Types.ObjectId(managerId),
      role: 'case_manager',
      active: { $ne: false },
    });
    if (!isManager) throw new BadRequestException('Choose an active case manager.');

    (c as any).assignedCaseManager = new Types.ObjectId(managerId);

    // Assigning a case manager never moves the case on. A case reaches the
    // case manager (COUPLE_SUBMITTED) only when both partners have completed
    // their information and approved the final review (approveCaseByUser);
    // until then the manager can be assigned but cannot act on it.
    await c.save();

    // Carry the couple's approved version into the CM stage, so the manager
    // opens an existing draft instead of having to generate one. A no-op on
    // reassignment, and when the couple have not approved a version yet.
    await this.agreementService.ensureCmStageInitialized(caseId, actorId);

    // The (re)assignment is in the audit trail already: the case history
    // hook records it, previous and new manager by name.

    const populated = await this.caseModel
      .findById(c._id)
      .populate('assignedCaseManager owner invitedUser')
      .exec();
    const cmObj = (populated as any).assignedCaseManager;

    // The newly assigned case manager is told, unless they picked the case
    // themselves. From here on, case-manager emails for this case go to them
    // only (MailService.caseManagerRecipientsFor).
    if (managerId !== previousManager && String(managerId) !== String(actorId)) {
      await this.mailService
        .sendCaseAssignedToCaseManager(populated, actorId)
        .catch((err) => console.error('Failed to email the assigned case manager', err));
    }

    // Users have firstName/lastName, not name.
    const cmName = cmObj
      ? [cmObj.firstName, cmObj.lastName].filter(Boolean).join(' ').trim()
      : '';
    const cmDetails = {
      name: cmName || 'Case Manager',
      email: cmObj && cmObj.email ? cmObj.email : null,
      phone: cmObj && cmObj.phone ? cmObj.phone : null,
    };
    // EM-008: the couple are told who their case manager is, when the case
    // manager changes (assigning the same one again sends nothing).
    if (managerId !== previousManager) {
      await this.mailService
        .sendCaseAssignedNotification(populated, cmDetails)
        .catch((err) => console.error('Failed to email the couple about their case manager', err));
    }
    return c;
  }
  async changeWorkflowStatus(
    caseId: string,
    status: string,
    actorId: string,
  ): Promise<CaseDocument> {
    if (!Types.ObjectId.isValid(caseId))
      throw new BadRequestException('Invalid case id');
    const c = await this.caseModel.findById(caseId);
    if (!c) throw new NotFoundException('Case not found');
    const normalized = (status || '').toUpperCase();
    if (!['CM', 'PAID', 'LAWYER'].includes(normalized))
      throw new BadRequestException('Invalid status');

    // The move is recorded in the audit trail by the case history hook when
    // the case is saved, with the real previous and new stage.
    if (normalized === 'CM') {
      c.workflowStatus = CaseWorkflowStatus.COUPLE_SUBMITTED;
      if (!c.assignedCaseManager)
        c.assignedCaseManager = Types.ObjectId.isValid(actorId)
          ? new Types.ObjectId(actorId)
          : null;
      await c.save();
      await this.notifyCaseManagersOfNewCmCase(c);
      return c;
    }
    if (normalized === 'PAID') {
      c.workflowStatus = CaseWorkflowStatus.DRAFT;
      c.fullyLocked = false;
      c.fullyLockedBy = null;
      c.fullyLockedAt = null;
      if (c.preQuestionnaireUser1) {
        c.preQuestionnaireUser1.submitted = false;
        c.preQuestionnaireUser1.submittedBy = null;

        c.preQuestionnaireUser1.submittedAt = null;
      }
      if (c.preQuestionnaireUser2) {
        c.preQuestionnaireUser2.submitted = false;
        c.preQuestionnaireUser2.submittedBy = null;
        c.preQuestionnaireUser2.submittedAt = null;
      }
      const sections = [
        'myInformation',
        'partnerInformation',
        'jointInformation',
        'independentLegalAdvice',
      ];

      for (const section of sections) {
        const s = this.ensureSectionStatus(c, section);

        s.locked = false;
        s.lockedBy = null;
        s.lockedAt = null;

        s.unlockedBy = Types.ObjectId.isValid(actorId)
          ? new Types.ObjectId(actorId)
          : null;

        s.unlockedAt = new Date();
      }
      await c.save();
      await this.notifyUsersCaseMovedToPaid(c);
      return c;
    }
    if (normalized === 'LAWYERS_ASSIGNED') {
      c.workflowStatus = CaseWorkflowStatus.LAWYERS_ASSIGNED;
      c.fullyLocked = true;
      c.fullyLockedBy = Types.ObjectId.isValid(actorId)
        ? new Types.ObjectId(actorId)
        : null;
      c.fullyLockedAt = new Date();
      await c.save();
      await this.notifyUsersToCompletePreLawyer(c);
      return c;
    }
    return c;
  }
  // The case entered Case Manager Review. With no case manager assigned,
  // every case manager is emailed; once one is assigned, only that one is
  // (MailService.caseManagerRecipientsFor, which also falls back to
  // CASE_MANAGER_EMAILS when the database has no case managers).
  private async notifyCaseManagersOfNewCmCase(c: CaseDocument) {
    try {
      await this.mailService.sendCaseManagerIntimation(c);
    } catch (err) {
      console.error(`Failed to notify case managers for case ${c.caseNumber ?? c._id}`, err);
    }
  }

  // Both questionnaires are in and both solicitors chosen: the case is ready
  // for the lawyer stage. Same routing as above.
  private async notifyCaseManagerPreLawyerCompleted(c: CaseDocument) {
    try {
      await this.mailService.sendPreLawyerCompletedToCaseManager(c);
    } catch (err) {
      console.error(`Failed to notify the case manager that case ${c.caseNumber ?? c._id} finished the pre-lawyer stage`, err);
    }
  }
  private async notifyUsersToCompletePreLawyer(c: CaseDocument) {
    const populated = await this.caseModel
      .findById(c._id)
      .populate('owner invitedUser')
      .exec();
    const recipients: string[] = [];
    if ((populated as any).owner && (populated as any).owner.email)
      recipients.push((populated as any).owner.email);
    if ((populated as any).invitedUser && (populated as any).invitedUser.email)
      recipients.push((populated as any).invitedUser.email);
    else if (c.invitedEmail) recipients.push(c.invitedEmail);
    const uniqueRecipients = Array.from(new Set(recipients)).filter(
      Boolean,
    ) as string[];
    const subject = `Next steps — please complete pre-lawyer questionnaire and select a lawyer`;
    const body = `Hi,

Thank you both for your emails.

To move forward, could you each please access the platform, complete the pre-lawyer questionnaire, and select your lawyers?

On the platform you will see a selection of lawyers to choose from, you will notice that some are £300 inclusive of VAT or VAT exempt, and others are £300 + VAT. You are both of course welcome to choose whichever lawyers you prefer, the difference is that there would be £60 of VAT applicable to the hourly rate of the lawyers who charge VAT.

Each of you needs to select a different lawyer, and your lawyers cannot work at the same law firm. This ensures that both of you will receive independent legal advice. Please note, you will each need to complete all 4 steps in the process before you are connected to your lawyers.

If you have any questions or need further assistance with these steps, please don’t hesitate to reach out. 

Best wishes,

Your Case Manager
`;
    if (
      uniqueRecipients.length > 0 &&
      typeof (this.mailService as any).sendMail === 'function'
    ) {
      for (const to of uniqueRecipients) {
        try {
          await (this.mailService as any).sendMail(to, subject, body);
        } catch (e) {}
      }
    }
  }
  private async notifyUsersCaseMovedToPaid(c: CaseDocument) {
    const populated = await this.caseModel
      .findById(c._id)
      .populate('owner invitedUser')
      .exec();
    const recipients: string[] = [];
    if ((populated as any).owner && (populated as any).owner.email)
      recipients.push((populated as any).owner.email);
    if ((populated as any).invitedUser && (populated as any).invitedUser.email)
      recipients.push((populated as any).invitedUser.email);
    else if (c.invitedEmail) recipients.push(c.invitedEmail);
    const uniqueRecipients = Array.from(new Set(recipients)).filter(
      Boolean,
    ) as string[];
    const subject = `Case moved to PAID — please re-open pre-questionnaire`;
    const body = `Hi,

Your case ${c.caseNumber ?? c._id} has been moved to 'Paid' by the Case Manager. This means the pre-lawyer questionnaire statuses have been reset and you can now update your answers.

Please login to the platform and edit your pre-lawyer questionnaire and required steps.

Regards,
Let's Prenup
`;
    if (
      uniqueRecipients.length > 0 &&
      typeof (this.mailService as any).sendMail === 'function'
    ) {
      for (const to of uniqueRecipients) {
        try {
          await (this.mailService as any).sendMail(to, subject, body);
        } catch (e) {}
      }
    }
  }

  async getQuestionnaireSection(
    caseId: string,
    sectionName: string,
    user: any,
  ) {
    if (!Types.ObjectId.isValid(caseId)) {
      throw new BadRequestException('Invalid case id');
    }

    const c = await this.caseModel.findById(caseId);

    if (!c) {
      throw new NotFoundException('Case not found');
    }

    const isPrivileged = this.isPrivilegedRole(user?.role);

    if (!isPrivileged) {
      const uid = (user?.id ?? user?._id)?.toString();

      if (c.owner?.toString() !== uid && c.invitedUser?.toString() !== uid) {
        throw new ForbiddenException('Forbidden');
      }
    }

    const sections = {
      myInformation: c.myInformation,

      partnerInformation: c.partnerInformation,

      jointInformation: c.jointInformation,

      independentLegalAdvice: c.independentLegalAdvice,
    };

    const status = (c.status as any)?.[sectionName] || {
      submitted: false,
      submittedBy: null,
      submittedAt: null,
      locked: false,
      lockedBy: null,
      lockedAt: null,
      unlockedBy: null,
      unlockedAt: null,
    };

    const data = (sections as any)[sectionName];

    if (!data) {
      throw new BadRequestException('Unknown section');
    }

    return {
      section: sectionName,
      data,
      status,
      fullyLocked: !!c.fullyLocked,
    };
  }

  private determineWorkflowStatus(c: CaseDocument): CaseWorkflowStatus {
    if (!c.paymentCompleted) {
      return CaseWorkflowStatus.NOT_PAID;
    }

    if (!c.approval?.user1Approved || !c.approval?.user2Approved) {
      return CaseWorkflowStatus.DRAFT;
    }

    if (
      c.approval.user1Approved &&
      c.approval.user2Approved &&
      !c.approval.caseManagerApproved
    ) {
      return CaseWorkflowStatus.COUPLE_SUBMITTED;
    }

    if (c.approval.caseManagerApproved) {
      return CaseWorkflowStatus.CM_APPROVED;
    }

    return CaseWorkflowStatus.DRAFT;
  }

  async getCasesByStatus(userId: string, status: string) {
    return this.caseModel
      .find({
        assignedCaseManager: new Types.ObjectId(userId),
        workflowStatus: status,
      })
      .populate('owner invitedUser assignedCaseManager')
      .sort({ createdAt: -1 })
      .exec();
  }


  async createQuestionnaireBackup(
    caseId: string,
    userId: string,
  ) {
    const caseDoc =
      await this.caseModel.findById(caseId);

    if (!caseDoc) {
      throw new NotFoundException(
        'Case not found',
      );
    }

    await this.questionnaireBackupModel.create({
      caseId,
      createdBy: userId,

      snapshot: {
        myInformation:
          caseDoc.myInformation,

        partnerInformation:
          caseDoc.partnerInformation,

        jointInformation:
          caseDoc.jointInformation,

        workflowStatus:
          caseDoc.workflowStatus,

        // Kept for the record (a revert restores only the fields above): what
        // the case looked like before a partner was removed.
        preQuestionnaireUser2:
          caseDoc.preQuestionnaireUser2,
        assignedLawyerP1:
          caseDoc.assignedLawyerP1 ?? null,
        assignedLawyerP2:
          caseDoc.assignedLawyerP2 ?? null,
        status:
          (caseDoc as any).status,
        approval:
          caseDoc.approval,
        fullyLocked:
          caseDoc.fullyLocked ?? false,
      },
    });

    return {
      success: true,
      message:
        'Questionnaire backup created',
    };
  }

  async revertQuestionnaire(
    caseId: string,
    userId: string,
  ) {
    const backup =
      await this.questionnaireBackupModel
        .findOne({
          caseId,
        })
        .sort({
          createdAt: -1,
        });

    if (!backup) {
      throw new NotFoundException(
        'No questionnaire backup found',
      );
    }

    await this.caseModel.findByIdAndUpdate(
      caseId,
      {
        myInformation:
          backup.snapshot.myInformation,

        partnerInformation:
          backup.snapshot.partnerInformation,

        jointInformation:
          backup.snapshot.jointInformation,

        workflowStatus:
          backup.snapshot.workflowStatus,
      },
    );

    return {
      success: true,
      message:
        'Questionnaire restored from backup',
    };
  }

  async getCaseStages(caseId: string): Promise<any> {
    const c = await this.caseModel
      .findById(caseId)
      .populate('owner invitedUser')
      .exec();

    if (!c) throw new NotFoundException('Case not found');

    let invite: any = null;
    try {
      invite = await this.partnerInvites.latest(caseId);
    } catch {
      invite = null;
    }

    // Stage A: Applicant Draft Created
    const stageA = {
      id: 'A',
      name: 'Applicant Draft Created',
      status: 'Completed',
      createdAt: (c as any).createdAt || null,
    };

    // Stages 1–3 (Registration and Payment, Primary / Secondary Applicant)
    // come from one shared definition, see case-stage-status.ts.
    const { stage1, stage2, stage3 } = buildCaseStageStatus(c, invite);

    // Stage 4: Partner Review Stage
    const approval = c.approval || ({} as any);
    const p1Status =
      approval.p1ReviewStatus ||
      (approval.user1Approved
        ? PartnerReviewStatus.FINAL_SUBMIT
        : PartnerReviewStatus.IN_PROGRESS);
    const p2Status =
      approval.p2ReviewStatus ||
      (approval.user2Approved
        ? PartnerReviewStatus.APPROVED
        : PartnerReviewStatus.IN_PROGRESS);
    const mutualStatus =
      approval.mutualApprovalAndSnapshot ||
      (approval.user1Approved && approval.user2Approved
        ? MutualApprovalStatus.COMPLETED
        : MutualApprovalStatus.PENDING);
    const timeline = approval.reviewTimeline || [];

    // Determine Scenario & Step
    let scenario = 'Scenario A — P2 approves without making changes';
    let currentStep = 1;
    let currentAction = 'Completing the package';

    // Bug 3 fix: only match the explicit action string so that P2 merely
    // approving (actorRole=SECONDARY) is not mistaken for making changes.
    const p2MadeChanges = timeline.some(
      (t: any) => t.action?.includes('Secondary Applicant — Changes Submitted'),
    );
    const p1MadeFurtherChanges = timeline.some(
      (t: any) =>
        t.action?.includes('Primary Applicant — Changes Submitted') ||
        t.action?.includes('Primary Applicant — Submitted Updated Version'),
    );

    if (p1MadeFurtherChanges) {
      scenario = 'Scenario C — P2 makes changes; P1 makes further changes';
      // Bug 4 fix: add steps 1 & 2 so all intermediate states are reachable.
      if (mutualStatus === MutualApprovalStatus.COMPLETED) {
        currentStep = 5;
        currentAction = 'P2 approves the latest version';
      } else if (
        p1Status === PartnerReviewStatus.FINAL_SUBMIT &&
        p2Status === PartnerReviewStatus.IN_REVIEW
      ) {
        currentStep = 4;
        currentAction = 'P1 makes further changes and submits to P2';
      } else if (p2Status === PartnerReviewStatus.FINAL_SUBMIT && p1Status === PartnerReviewStatus.IN_REVIEW) {
        currentStep = 3;
        currentAction = 'P2 makes changes and submits to P1';
      } else if (p1Status === PartnerReviewStatus.FINAL_SUBMIT) {
        currentStep = 2;
        currentAction = 'P1 submits to P2';
      } else {
        currentStep = 1;
        currentAction = 'Completing the package';
      }
    } else if (p2MadeChanges) {
      scenario = 'Scenario B — P2 makes changes; P1 accepts';
      // Bug 4 fix: add steps 1 & 2 so every intermediate state is reachable.
      if (mutualStatus === MutualApprovalStatus.COMPLETED) {
        currentStep = 4;
        currentAction = 'P1 approves the updated version';
      } else if (p2Status === PartnerReviewStatus.FINAL_SUBMIT && p1Status === PartnerReviewStatus.IN_REVIEW) {
        currentStep = 3;
        currentAction = 'P2 makes changes and submits to P1';
      } else if (p1Status === PartnerReviewStatus.FINAL_SUBMIT) {
        currentStep = 2;
        currentAction = 'P1 submits to P2';
      } else {
        currentStep = 1;
        currentAction = 'Completing the package';
      }
    } else {
      scenario = 'Scenario A — P2 approves without making changes';
      if (mutualStatus === MutualApprovalStatus.COMPLETED) {
        currentStep = 3;
        currentAction = 'P2 approves without changes';
      } else if (p1Status === PartnerReviewStatus.FINAL_SUBMIT) {
        currentStep = 2;
        currentAction = 'P1 submits to P2';
      } else {
        currentStep = 1;
        currentAction = 'Completing the package';
      }
    }

    const stage4 = {
      id: '4',
      name: 'Partner Review Stage',
      status:
        mutualStatus === MutualApprovalStatus.COMPLETED
          ? 'Completed'
          : currentStep > 1
            ? 'In Progress'
            : 'Pending',
      scenario,
      currentStep,
      action: currentAction,
      p1Status,
      p2Status,
      mutualApprovalAndSnapshot: mutualStatus,
      timeline,
      locked: Boolean(c.status?.jointInformation?.locked),
    };

    return {
      caseId: c._id,
      caseNumber: c.caseNumber,
      title: c.title,
      workflowStatus: c.workflowStatus,
      stageA,
      stage1,
      stage2,
      stage3,
      stage4,
    };
  }
}

