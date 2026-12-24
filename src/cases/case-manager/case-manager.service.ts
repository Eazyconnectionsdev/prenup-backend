// src/case-manager/case-manager.service.ts

import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { InjectModel } from '@nestjs/mongoose';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Model, Types } from 'mongoose';
import { AUDIT_EVENT } from '../../common/audit-log/events/audit.event';
import { AuditLogService } from '../../common/audit-log/audit-log.service';
import {
  AuditAction,
  AuditModule as AuditModuleName,
} from '../../common/audit-log/enum/audit-action.enum';

import { Case, CaseWorkflowStatus, MutualApprovalStatus, PartnerReviewStatus } from '../schemas/case.schema';
import { RETURNABLE_STAGES } from './cm-action.guard';
import { IlaResetDto } from './dto/ila-reset.dto';
import type { PreQuestionnaireReset } from '../schemas/case.schema';
import { Lawyer } from '../schemas/lawyer.schema';

import { ReturnDraftDto } from './dto/return-draft.dto';
import { AssignLawyersDto } from './dto/assign-lawyers.dto';
import { ReassignLawyerDto } from './dto/reassign-lawyer.dto';
import { LawyerSide, caseLawyerIds } from '../case-access.util';
import { SAME_FIRM_FOR_STAFF, assertDifferentFirm, firmIdOf } from '../lawyer-firm';
import { CreateNoteDto } from './dto/create-note.dto';
import { CreateVersionDto } from './dto/create-version.dto';
import { ApproveCaseDto } from './dto/approve-case.dto';
import {
  CaseManagerNote,
} from '../../cases/schemas/case_manager_notes.schema';

import { DocumentCategory } from '../../cases/schemas/case_documents.schema';
import { CaseFilesService } from '../case-files/case-files.service';

import {
  CaseVersion,
} from '../../cases/schemas/case_versions.schema';

import {
  CaseTimeline,
} from '../../cases/schemas/case_timeline.schema';

import {
  CaseAuditLog,
} from '../../cases/schemas/case_audit_logs.schema';

import {
  AgreementVersion,
  LEGACY_AGREEMENT_VERSION_MODEL,
} from '../../cases/schemas/agreement_versions.schema';

import {
  CaseChangeSet,
} from '../../cases/schemas/case_changesets.schema';

import { MailService } from '../../mail/mail.service';
import { AgreementService } from '../../agreement/agreement.service';
// The free-text actions the older case_audit_logs helper is called with, and
// the audit action each one stands for.
const CM_LEGACY_AUDIT_ACTIONS: Record<string, AuditAction> = {
  RETURN_TO_DRAFT: AuditAction.DRAFT_RETURNED,
  NOTE_DELETED: AuditAction.DELETED,
  DOCUMENT_DELETED: AuditAction.DELETED,
  CASE_ARCHIVED: AuditAction.CASE_ARCHIVED,
};

@Injectable()
export class CaseManagerService {
  constructor(
    private readonly mailService: MailService,

    private readonly agreementService: AgreementService,

    @InjectModel(CaseManagerNote.name)
    private readonly noteModel: Model<CaseManagerNote>,

    private readonly caseFiles: CaseFilesService,

    @InjectModel(CaseVersion.name)
    private readonly versionModel: Model<CaseVersion>,

    @InjectModel(CaseTimeline.name)
    private readonly timelineModel: Model<CaseTimeline>,

    @InjectModel(CaseAuditLog.name)
    private readonly auditLogModel: Model<CaseAuditLog>,

    @InjectModel(LEGACY_AGREEMENT_VERSION_MODEL)
    private readonly agreementVersionModel: Model<AgreementVersion>,

    @InjectModel(CaseChangeSet.name)
    private readonly changeSetModel: Model<CaseChangeSet>,

    @InjectModel(Case.name)
    private readonly caseModel: Model<Case>,

    @InjectModel(Lawyer.name)
    private readonly lawyerModel: Model<Lawyer>,

    private readonly eventEmitter: EventEmitter2,
    private readonly auditLogService: AuditLogService,
  ) { }

  /**
   * One line in the case's audit trail (the audit_logs collection behind the
   * Audit tab). Emitted, so a failed write can never fail the action.
   */
  private recordAudit(entry: {
    caseId: Types.ObjectId | string;
    userId: Types.ObjectId | string;
    action: AuditAction;
    module?: string;
    entityType?: string;
    entityId?: Types.ObjectId | string;
    stage?: string;
    notes?: string;
    changedFields?: Record<string, { old: any; new: any }>;
  }) {
    if (!entry.caseId || !entry.userId) return;
    this.eventEmitter.emit(AUDIT_EVENT, {
      module: entry.module ?? AuditModuleName.CASE_MANAGER,
      entityType: entry.entityType ?? 'Case',
      entityId: entry.entityId ?? entry.caseId,
      caseId: entry.caseId,
      action: entry.action,
      userId: entry.userId,
      // Left to the audit service, which takes the signed-in user's real role
      // (an admin acting on a case is not a case manager).
      stage: entry.stage,
      notes: entry.notes,
      changedFields: entry.changedFields,
    });
  }

  // ====================================================
  // DASHBOARD
  // ====================================================

  async getDashboard(userId: string) {
    const [
      totalCases,

      partnerNotInvited,
      partnerFilling,

      returnedToDraft,
      awaitingCmReview,

      p1QuestionnairePending,
      p2QuestionnairePending,

      p1ConfirmationPending,
      p2ConfirmationPending,

      p1LawyerApprovalPending,
      p2LawyerApprovalPending,

      completedCases,

      readyForArchive,
    ] = await Promise.all([
      // ==========================================
      // TOTAL
      // ==========================================
      this.caseModel.countDocuments(),

      // ==========================================
      // PARTNER FILLING
      // ==========================================
      this.caseModel.countDocuments({
        workflowStatus: CaseWorkflowStatus.DRAFT,
        partnerInvited: false,
      }),

      this.caseModel.countDocuments({
        workflowStatus: CaseWorkflowStatus.DRAFT,
        partnerInvited: true,
      }),

      // ==========================================
      // CM REVIEW
      // ==========================================
      this.caseModel.countDocuments({
        workflowStatus: CaseWorkflowStatus.DRAFT,
        cmReturnReason: {
          $exists: true,
          $ne: null,
        },
      }),

      this.caseModel.countDocuments({
        workflowStatus:
          CaseWorkflowStatus.COUPLE_SUBMITTED,
      }),

      // ==========================================
      // LEGAL REVIEW
      // PRE-LAWYER QUESTIONNAIRE
      // ==========================================
      this.caseModel.countDocuments({
        workflowStatus:
          CaseWorkflowStatus.PRE_LAWYER_PENDING,

        $or: [
          {
            preQuestionnaireUser1: {
              $exists: false,
            },
          },
          {
            'preQuestionnaireUser1.submitted':
              false,
          },
        ],
      }),

      this.caseModel.countDocuments({
        workflowStatus:
          CaseWorkflowStatus.PRE_LAWYER_PENDING,

        $or: [
          {
            preQuestionnaireUser2: {
              $exists: false,
            },
          },
          {
            'preQuestionnaireUser2.submitted':
              false,
          },
        ],
      }),

      // ==========================================
      // CLIENT CONFIRMATION
      // ==========================================
      this.caseModel.countDocuments({
        workflowStatus:
          CaseWorkflowStatus.LAWYER_REVIEW,

        $or: [
          {
            p1Confirmed: false,
          },
          {
            p1Confirmed: {
              $exists: false,
            },
          },
        ],
      }),

      this.caseModel.countDocuments({
        workflowStatus:
          CaseWorkflowStatus.LAWYER_REVIEW,

        $or: [
          {
            p2Confirmed: false,
          },
          {
            p2Confirmed: {
              $exists: false,
            },
          },
        ],
      }),

      // ==========================================
      // ILA
      // ==========================================
      this.caseModel.countDocuments({
        workflowStatus:
          CaseWorkflowStatus.LAWYER_ILA_PENDING,

        $or: [
          {
            p1ILACompleted: false,
          },
          {
            p1ILACompleted: {
              $exists: false,
            },
          },
        ],
      }),

      this.caseModel.countDocuments({
        workflowStatus:
          CaseWorkflowStatus.LAWYER_ILA_PENDING,

        $or: [
          {
            p2ILACompleted: false,
          },
          {
            p2ILACompleted: {
              $exists: false,
            },
          },
        ],
      }),

      // ==========================================
      // COMPLETED
      // ==========================================
      this.caseModel.countDocuments({
        workflowStatus:
          CaseWorkflowStatus.COMPLETED,
      }),

      // ==========================================
      // READY FOR ARCHIVE
      // ==========================================
      this.caseModel.countDocuments({
        readyForArchive: true,
      }),
    ]);

    return {
      totalCases,

      partnerFilling: {
        total:
          partnerNotInvited +
          partnerFilling,

        partnerNotInvited,

        partnerFilling,
      },

      cmReview: {
        total:
          returnedToDraft +
          awaitingCmReview,

        returnedToDraft,

        awaitingCmReview,
      },

      legalReview: {
        total:
          p1QuestionnairePending +
          p2QuestionnairePending +
          p1ConfirmationPending +
          p2ConfirmationPending +
          p1LawyerApprovalPending +
          p2LawyerApprovalPending,

        preLawyer: {
          p1QuestionnairePending,
          p2QuestionnairePending,
        },

        clientConfirmation: {
          p1ConfirmationPending,
          p2ConfirmationPending,
        },

        lawyerSignOff: {
          p1LawyerApprovalPending,
          p2LawyerApprovalPending,
        },
      },

      completed: {
        total: completedCases,
        executionPackGenerated:
          completedCases,
      },

      readyForArchive: {
        total: readyForArchive,
      },
    };
  }

  async getStageSummary(userId: string) {
    return {
      partnerFilling:
        await this.caseModel.countDocuments({
          workflowStatus:
            CaseWorkflowStatus.DRAFT,
        }),

      cmReview:
        await this.caseModel.countDocuments({
          workflowStatus:
            CaseWorkflowStatus.COUPLE_SUBMITTED,
        }),

      preLawyerPending:
        await this.caseModel.countDocuments({
          workflowStatus:
            CaseWorkflowStatus.PRE_LAWYER_PENDING,
        }),

      lawyersAssigned:
        await this.caseModel.countDocuments({
          workflowStatus:
            CaseWorkflowStatus.LAWYERS_ASSIGNED,
        }),


      archived:
        await this.caseModel.countDocuments({
          workflowStatus:
            CaseWorkflowStatus.ARCHIVED,
        }),
    };
  }

  // ====================================================
  // OVERVIEW
  // ====================================================

  async getCaseOverview(caseId: string) {
    const caseDoc = await this.caseModel
      .findById(caseId)
      .populate('owner')
      .populate('invitedUser')
      .populate('assignedCaseManager')
      .populate({ path: 'assignedLawyerP1', populate: { path: 'company', select: 'name website email phone' } })
      .populate({ path: 'assignedLawyerP2', populate: { path: 'company', select: 'name website email phone' } })
      // The solicitor each partner chose (the current flow), with their firm.
      .populate({ path: 'preQuestionnaireUser1.selectedLawyer', populate: { path: 'company', select: 'name website email phone' } })
      .populate({ path: 'preQuestionnaireUser2.selectedLawyer', populate: { path: 'company', select: 'name website email phone' } });

    if (!caseDoc) {
      throw new NotFoundException('Case not found');
    }

    return caseDoc;
  }

  async getCaseStatus(caseId: string) {
    const caseDoc = await this.caseModel.findById(caseId);

    if (!caseDoc) {
      throw new NotFoundException('Case not found');
    }

    return {
      workflowStatus: caseDoc.workflowStatus,
      fullyLocked: caseDoc.fullyLocked,
      priority: caseDoc.priority,
    };
  }

  // ====================================================
  // RETURN TO DRAFT
  // ====================================================
  async returnToDraft(
    caseId: string,
    dto: ReturnDraftDto,
    userId: string,
  ) {
    const caseDoc =
      await this.caseModel
        .findById(caseId)
        .populate('owner')
        .populate('invitedUser');

    if (!caseDoc) {
      throw new NotFoundException(
        'Case not found',
      );
    }

    // A note for each partner; an older screen's single reason goes to both.
    const shared = (dto.reason ?? '').trim();
    const p1Note = (dto.p1Note ?? '').trim() || shared;
    const p2Note = (dto.p2Note ?? '').trim() || shared;
    if (p1Note.length < 5 && p2Note.length < 5) {
      throw new BadRequestException(
        'Write a note (at least 5 characters) for at least one partner explaining what needs to change.',
      );
    }

    const nameOf = (u: any, fallback: string) =>
      [u?.firstName, u?.lastName].filter(Boolean).join(' ').trim() || fallback;
    const p1Name = nameOf(caseDoc.owner, 'Partner 1');
    const p2Name = nameOf(caseDoc.invitedUser, 'Partner 2');
    // One text for the timeline, audit log and staff screens.
    const reason = [
      p1Note && `${p1Name} (Partner 1): ${p1Note}`,
      p2Note && `${p2Name} (Partner 2): ${p2Note}`,
    ]
      .filter(Boolean)
      .join('\n');

    // Handing the case over locked the couple's sections and recorded both
    // final-review approvals. Returning it reopens all of that, so the couple
    // can make the changes and hand it back the usual way: the owner sends the
    // joint section for review again and the partner approves it.
    const plain: any = caseDoc.toObject();
    const status: any = { ...(plain.status ?? {}) };
    for (const name of ['myInformation', 'partnerInformation', 'jointInformation']) {
      if (status[name]) {
        status[name] = { ...status[name], locked: false, lockedBy: null, lockedAt: null };
      }
    }
    if (status.jointInformation) {
      status.jointInformation = {
        ...status.jointInformation,
        submitted: false,
        submittedBy: null,
        submittedAt: null,
      };
    }
    const approval: any = { ...(plain.approval ?? {}) };
    Object.assign(approval, {
      user1Approved: false,
      user1ApprovedAt: null,
      user2Approved: false,
      user2ApprovedAt: null,
      p1ReviewStatus: PartnerReviewStatus.IN_PROGRESS,
      p2ReviewStatus: PartnerReviewStatus.IN_PROGRESS,
      mutualApprovalAndSnapshot: MutualApprovalStatus.PENDING,
      mutualApprovalCompletedAt: null,
      caseManagerApproved: false,
      caseManagerApprovedAt: null,
      disapprovedBy: null,
      disapprovalReason: null,
      reviewTimeline: [
        ...(approval.reviewTimeline ?? []),
        {
          action: 'Case Manager — Returned for Changes',
          actor: Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : null,
          actorRole: 'SYSTEM',
          p1Status: PartnerReviewStatus.IN_PROGRESS,
          p2Status: PartnerReviewStatus.IN_PROGRESS,
          mutualStatus: MutualApprovalStatus.PENDING,
          timestamp: new Date(),
          notes: reason,
        },
      ],
    });

    // Once only, like approval: a double click must not return the case
    // twice (and email the couple twice).
    const claimed = await this.caseModel.findOneAndUpdate(
      {
        _id: caseDoc._id,
        workflowStatus: { $in: RETURNABLE_STAGES },
      },
      {
        $set: {
          workflowStatus: CaseWorkflowStatus.DRAFT,
          fullyLocked: false,
          cmApproved: false,
          cmApprovedAt: null,
          cmApprovedBy: null,
          cmReturnReason: reason,
          cmReturnNotes: { p1: p1Note, p2: p2Note },
          status,
          approval,
        },
      },
      { new: true },
    );
    if (!claimed) {
      throw new ConflictException(
        'This case can no longer be returned to the couple.',
      );
    }

    await this.createTimelineEntry(
      caseId,
      userId,
      'RETURN_TO_DRAFT',
      reason,
    );

    await this.createAuditLog(
      caseId,
      userId,
      'RETURN_TO_DRAFT',
      reason,
    );

    await this.mailService
      .sendCaseReturnedToDraft(caseDoc, { p1: p1Note, p2: p2Note }, userId)
      .catch(() => null);

    return {
      success: true,
      workflowStatus:
        CaseWorkflowStatus.DRAFT,
    };
  }

  // ====================================================
  // APPROVE CASE
  // ====================================================
  async approveCase(
    caseId: string,
    dto: ApproveCaseDto,
    userId: string,
  ) {
    const caseDoc =
      await this.caseModel
        .findById(caseId)
        .populate('owner')
        .populate('invitedUser');

    if (!caseDoc) {
      throw new NotFoundException(
        'Case not found',
      );
    }

    // The case manager approves on each partner's confirmation document, so
    // both must be on file (POST p1-confirmation / p2-confirmation) first.
    const missing = [
      !caseDoc.p1Confirmed ? 'Partner 1' : null,
      !caseDoc.p2Confirmed ? 'Partner 2' : null,
    ].filter(Boolean);
    if (missing.length) {
      throw new BadRequestException(
        `Upload the confirmation document for ${missing.join(' and ')} before approving the case.`,
      );
    }

    // The route guard (CmActionGuard 'review') has already checked the case is
    // with this case manager. Approval also hands the solicitors the case
    // manager's agreement draft, so there must be one: carry the couple's
    // approved version over if the manager has not generated their own.
    await this.agreementService.ensureCmStageInitialized(caseId, userId);
    let { canInitialize } =
      await this.agreementService.getLawyerStageReadiness(caseId);
    if (!canInitialize) {
      // Neither a case manager draft nor the couple's version to carry over:
      // draft one from the questionnaire answers now, rather than making the
      // case manager press a separate button first.
      await this.agreementService
        .cmGenerateDocument(caseId, userId)
        .catch(() => null);
      ({ canInitialize } =
        await this.agreementService.getLawyerStageReadiness(caseId));
    }
    if (!canInitialize) {
      throw new BadRequestException(
        "Generate the case manager's agreement draft before approving the case.",
      );
    }

    const now = new Date();
    const actorId = Types.ObjectId.isValid(userId)
      ? new Types.ObjectId(userId)
      : null;

    // Approve once only. The stage change is claimed in one atomic update, so
    // a double click, two tabs or two case managers cannot each approve (and
    // each send the couple an approval email): only the first finds the case
    // still with the case manager.
    //
    // Recorded here: the approval itself, not just the stage. returnToDraft
    // clears these, so approve is what has to set them -- and the couple's
    // dashboard and sidebar open their independent-legal-advice steps off
    // approval.caseManagerApproved.
    const approval: any = { ...((caseDoc.toObject() as any).approval ?? {}) };
    approval.caseManagerApproved = true;
    approval.caseManagerApprovedAt = now;
    approval.approvedBy = actorId;

    // A case returned during the pre-lawyer steps keeps the partners'
    // questionnaires and chosen solicitors. If both had already finished, the
    // case goes straight back to that stage rather than waiting for a step
    // nobody has left to take.
    const plainPre: any = caseDoc.toObject();
    const preDone = (slot: any) => Boolean(slot?.submitted && slot?.selectedLawyer);
    const nextStatus =
      preDone(plainPre.preQuestionnaireUser1) && preDone(plainPre.preQuestionnaireUser2)
        ? CaseWorkflowStatus.PRE_LAWYER_COMPLETED
        : CaseWorkflowStatus.CM_APPROVED;

    const claimed = await this.caseModel.findOneAndUpdate(
      {
        _id: caseDoc._id,
        workflowStatus: CaseWorkflowStatus.COUPLE_SUBMITTED,
        cmApproved: { $ne: true },
      },
      {
        $set: {
          workflowStatus: nextStatus,
          cmApproved: true,
          cmApprovedAt: now,
          cmApprovedBy: actorId,
          cmReturnReason: null,
          cmReturnNotes: null,
          approval,
        },
      },
      { new: true },
    );
    if (!claimed) {
      throw new ConflictException('This case has already been approved.');
    }

    // Approval freezes the CM draft as what the solicitors work from: carry it
    // into the lawyer stage now, so check-out has a baseline waiting for it.
    await this.agreementService.ensureLawyerStageInitialized(
      caseId,
      userId,
    );

    this.recordAudit({
      caseId,
      userId,
      action: AuditAction.APPROVED,
      stage: 'Case manager approval',
      notes: dto?.comments
        ? `Case approved — ${dto.comments}`
        : 'Case approved by the case manager',
      changedFields: {
        workflowStatus: {
          old: CaseWorkflowStatus.COUPLE_SUBMITTED,
          new: nextStatus,
        },
        'approval.caseManagerApproved': { old: false, new: true },
      },
    });

    await this.createTimelineEntry(
      caseId,
      userId,
      'CM_APPROVED',
    );

    // The approval is saved by now; a mail problem must not report it as
    // failed (the case manager would only be refused on trying again).
    await this.mailService
      .sendCaseApproved(caseDoc, { comments: dto?.comments ?? null, actorId: userId })
      .catch(() => null);

    return {
      success: true,
      status: nextStatus,
    };
  }

  // ====================================================
  // COUPLE APPROVALS
  // ====================================================

  /**
   * Emails both partners asking them to confirm their information; a reply
   * goes to the case manager, who uploads it as that partner's confirmation
   * document. The case records when it was last asked and by whom. Nothing is
   * recorded when no email could be sent, so the case manager can try again.
   */
  async requestCoupleApproval(
    caseId: string,
    userId: string,
    message?: string | null,
  ) {
    const c = await this.caseModel
      .findById(caseId)
      .select('owner invitedUser invitedEmail partnerInviteDetails assignedCaseManager caseNumber')
      .lean()
      .exec();
    if (!c) throw new NotFoundException('Case not found');

    const { sent, failed } = await this.mailService.sendCoupleConfirmationRequest(c, {
      message,
      actorId: userId,
    });
    if (!sent.length) {
      throw new ServiceUnavailableException(
        'The email to the partners could not be sent. Please try again.',
      );
    }

    const requestedAt = new Date();
    await this.caseModel
      .updateOne(
        { _id: c._id },
        {
          $set: {
            coupleApprovalRequestedAt: requestedAt,
            coupleApprovalRequestedBy: Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : null,
          },
        },
      )
      .exec();

    const notes =
      (failed.length
        ? `Asked to confirm their information by email; ${failed.length} of ${sent.length + failed.length} emails could not be sent`
        : 'Both partners asked to confirm their information by email') +
      (message?.trim() ? `\nMessage: ${message.trim()}` : '');
    this.recordAudit({
      caseId,
      userId,
      action: AuditAction.COUPLE_APPROVAL_REQUESTED,
      stage: 'Couple confirmation',
      notes,
    });

    await this.createTimelineEntry(
      caseId,
      userId,
      'COUPLE_APPROVAL_REQUESTED',
      notes,
    );

    return { success: true, requestedAt, sent: sent.length, failed: failed.length };
  }

  async uploadP1Confirmation(
    caseId: string,
    file: any,
    userId: string,
  ) {
    // The confirmation is the document: without one there is nothing to
    // record, and approval depends on this flag.
    if (!file) {
      throw new BadRequestException(
        'Choose the confirmation document to upload.',
      );
    }

    const c =
      await this.caseModel.findById(
        caseId,
      );

    if (!c) {
      throw new NotFoundException(
        'Case not found',
      );
    }

    // Stored before the flag is set: no file, no confirmation.
    await this.uploadDocument(caseId, file, userId, {
      category: DocumentCategory.COUPLE_CONFIRMATION,
      side: 'P1',
    });

    c.p1Confirmed = true;

    c.p1ConfirmedAt =
      new Date();

    await c.save();

    this.recordAudit({
      caseId,
      userId,
      action: AuditAction.UPLOAD_CONFIRMED,
      stage: 'Couple confirmation',
      notes: "Primary applicant's confirmation uploaded",
      changedFields: { p1Confirmed: { old: false, new: true } },
    });

    return c;
  }

  async uploadP2Confirmation(
    caseId: string,
    file: any,
    userId: string,
  ) {
    // The confirmation is the document: without one there is nothing to
    // record, and approval depends on this flag.
    if (!file) {
      throw new BadRequestException(
        'Choose the confirmation document to upload.',
      );
    }

    const c =
      await this.caseModel.findById(
        caseId,
      );

    if (!c) {
      throw new NotFoundException(
        'Case not found',
      );
    }

    // Stored before the flag is set: no file, no confirmation.
    await this.uploadDocument(caseId, file, userId, {
      category: DocumentCategory.COUPLE_CONFIRMATION,
      side: 'P2',
    });

    c.p2Confirmed = true;

    c.p2ConfirmedAt =
      new Date();

    // Uploaded by the case manager during their review: it records the
    // partner's confirmation only and does not move the case on (it used to
    // jump straight to LAWYER_REVIEW_COMPLETED, before any lawyer was chosen).
    await c.save();

    this.recordAudit({
      caseId,
      userId,
      action: AuditAction.UPLOAD_CONFIRMED,
      stage: 'Couple confirmation',
      notes: "Secondary applicant's confirmation uploaded",
      changedFields: { p2Confirmed: { old: false, new: true } },
    });

    return c;
  }


  private generateChangeSet(
    previous: any,
    current: any,
  ) {
    const changes: any[] = [];

    const keys = new Set([
      ...Object.keys(previous || {}),
      ...Object.keys(current || {}),
    ]);

    for (const key of keys) {
      const oldValue =
        previous?.[key];

      const newValue =
        current?.[key];

      if (
        JSON.stringify(oldValue) !==
        JSON.stringify(newValue)
      ) {
        changes.push({
          field: key,
          previousValue: oldValue,
          newValue,
          action:
            oldValue === undefined
              ? 'ADDED'
              : newValue === undefined
                ? 'REMOVED'
                : 'CHANGED',
        });
      }
    }

    return changes;
  }

  async getConfirmations(
    caseId: string,
  ) {
    const caseDoc =
      await this.caseModel.findById(caseId);

    if (!caseDoc) {
      throw new NotFoundException(
        'Case not found',
      );
    }

    return {
      p1Confirmed:
        caseDoc.p1Confirmed,

      p2Confirmed:
        caseDoc.p2Confirmed,

      p1ConfirmedAt:
        caseDoc.p1ConfirmedAt,

      p2ConfirmedAt:
        caseDoc.p2ConfirmedAt,
    };
  }

  // ====================================================
  // LAWYER ASSIGNMENT
  // ====================================================

  /** Lawyers a case manager can pick from (taking cases), with their firm. */
  async availableLawyers(caseId: string) {
    return this.lawyerModel
      .find({ status: { $nin: ['unavailable', 'archived'] } })
      .select('name firstName middleName lastName jobTitle company status')
      .populate('company', 'name')
      .sort({ firstName: 1, lastName: 1, name: 1 })
      .lean();
  }

  /**
   * Replace one partner's lawyer. Only that side starts again: its lawyer
   * review, ILA, sign-off and final confirmation are cleared, and a case that
   * had moved past the legal review goes back to Legal Review. The other
   * partner's lawyer and progress are left as they are.
   */
  async reassignLawyer(caseId: string, dto: ReassignLawyerDto, userId: string, actorRole?: string) {
    const reason = dto.reason?.trim();
    if (!reason) throw new BadRequestException('Please give a reason for changing the lawyer.');
    const caseDoc = await this.caseModel.findById(caseId);
    if (!caseDoc) throw new NotFoundException('Case not found');

    const n = dto.side === 'P1' ? 1 : 2;
    const other = dto.side === 'P1' ? 'p2' : 'p1';
    const current = caseLawyerIds(caseDoc as any);
    const before = dto.side === 'P1' ? current.p1 : current.p2;

    if (before && before === dto.lawyerId) {
      throw new BadRequestException('This lawyer is already acting for this partner.');
    }
    if (current[other] && current[other] === dto.lawyerId) {
      throw new BadRequestException(
        "This lawyer acts for the other partner. Each partner needs their own, independent lawyer.",
      );
    }
    const lawyer: any = await this.lawyerModel.findById(dto.lawyerId).populate('company', 'name').lean();
    if (!lawyer) throw new BadRequestException('Lawyer not found');
    if (lawyer.status === 'unavailable' || lawyer.status === 'archived') {
      throw new BadRequestException('This lawyer is not taking cases at the moment.');
    }
    await assertDifferentFirm(this.lawyerModel, lawyer, current[other], SAME_FIRM_FOR_STAFF);
    const previous: any = before ? await this.lawyerModel.findById(before).lean() : null;

    const lawyerObjId = new Types.ObjectId(dto.lawyerId);
    const p = `p${n}`;
    const set: Record<string, any> = {
      [`preQuestionnaireUser${n}.selectedLawyer`]: lawyerObjId,
      [`assignedLawyerP${n}`]: lawyerObjId,
      [`${p}LawyerApproved`]: false,
      [`${p}LawyerApprovedAt`]: null,
      [`${p}ILACompleted`]: false,
      [`${p}ILACompletedAt`]: null,
      [`${p}ILAFile`]: null,
      [`${p}LawyerSigned`]: false,
      [`${p}LawyerSignedAt`]: null,
      [`finalP${n}Confirmed`]: false,
      [`finalP${n}ConfirmedAt`]: null,
      lawyerReviewCompleted: false,
      lawyerReviewCompletedAt: null,
    };
    const PAST_REVIEW = [
      CaseWorkflowStatus.LAWYER_REVIEW_COMPLETED,
      CaseWorkflowStatus.LAWYER_ILA_PENDING,
      CaseWorkflowStatus.LAWYER_SIGNOFF_COMPLETE,
      CaseWorkflowStatus.LAWYER_CLIENT_CONFIRMATION,
    ] as string[];
    const oldStatus = caseDoc.workflowStatus as string;
    if (PAST_REVIEW.includes(oldStatus)) set.workflowStatus = CaseWorkflowStatus.LAWYER_REVIEW;

    const nameOfLawyer = (l: any) =>
      l ? [l.firstName, l.lastName].filter(Boolean).join(' ').trim() || l.name || l.email || String(l._id) : null;
    const history: PreQuestionnaireReset = {
      kind: 'lawyer-change',
      at: new Date(),
      by: new Types.ObjectId(userId),
      byRole: actorRole,
      reason,
      previousLawyer: before ? new Types.ObjectId(before) : null,
      previousLawyerName: nameOfLawyer(previous),
      previousSelectedAt: (caseDoc as any)[`preQuestionnaireUser${n}`]?.selectedAt ?? null,
      newLawyer: lawyerObjId,
      newLawyerName: nameOfLawyer(lawyer),
    };
    const updated = await this.caseModel.findOneAndUpdate(
      { _id: caseDoc._id, workflowStatus: oldStatus },
      { $set: set, $push: { [`preQuestionnaireUser${n}.resetHistory`]: history } },
      { new: true },
    );
    if (!updated) {
      throw new BadRequestException('The case changed while you were doing this. Please reload and try again.');
    }

    // The outgoing lawyer may hold the agreement check-out.
    if (previous) {
      const ids = [previous._id, previous.user, previous.userId].filter(Boolean).map(String);
      await this.agreementService.releaseLockHeldBy(caseId, ids);
    }

    const nameOf = (l: any) =>
      l ? [l.firstName, l.lastName].filter(Boolean).join(' ').trim() || l.name || l.email || String(l._id) : 'none';
    const note = `Partner ${n}'s lawyer changed from ${nameOf(previous)} to ${nameOf(lawyer)} — ${reason}`;

    this.recordAudit({
      caseId,
      userId,
      action: AuditAction.LAWYERS_ASSIGNED,
      stage: 'Lawyer reassigned',
      notes: note,
      changedFields: {
        // By name, so the trail reads without looking the ids up.
        [`Partner ${n} lawyer`]: {
          old: previous ? nameOf(previous) : 'Unassigned',
          new: nameOf(lawyer),
        },
        ...(set.workflowStatus ? { workflowStatus: { old: oldStatus, new: set.workflowStatus } } : {}),
      },
    });
    await this.createTimelineEntry(caseId, userId, 'LAWYER_REASSIGNED', note);

    // The partner hears who acts for them now; the previous solicitor, that
    // they no longer do. A failed email never undoes the change.
    const notified = await this.mailService
      .sendSolicitorChanged(updated, { side: dto.side, previousLawyer: previous, newLawyer: lawyer, reason })
      .catch(() => ({ partner: false, lawyer: false }));

    return Object.assign(updated.toObject(), { notified });
  }

  /**
   * Why this partner's solicitor can no longer be reset, or null: once they
   * have approved, signed off or taken the agreement to work on, a reset would
   * undo their work. (Fees are paid to the firm directly, so payment is not
   * known here.) Later stages are refused by the 'ila-reset' guard.
   */
  private async solicitorStartedWork(caseDoc: any, n: 1 | 2, lawyer: any): Promise<string | null> {
    const p = `p${n}`;
    if (caseDoc?.[`${p}LawyerApproved`] || caseDoc?.[`${p}ILACompleted`] || caseDoc?.[`${p}LawyerSigned`]) {
      return 'has already approved or signed off their part of the case';
    }
    if (lawyer) {
      const ids = [lawyer._id, lawyer.user, lawyer.userId].filter(Boolean).map(String);
      if (await this.agreementService.isLockHeldBy(String(caseDoc._id), ids)) {
        return 'has the agreement checked out and is working on it';
      }
    }
    return null;
  }

  private ilaNameOf(l: any): string | null {
    return l ? [l.firstName, l.lastName].filter(Boolean).join(' ').trim() || l.name || l.email || String(l._id) : null;
  }

  /**
   * Reset one partner's solicitor selection, so that partner chooses again
   * themselves. Only that side changes: the questionnaire and the other
   * partner's choice stay. The previous choice is kept in the history; the
   * partner and the previous solicitor are emailed.
   */
  async resetLawyerSelection(caseId: string, dto: IlaResetDto, actor: { id: string; role?: string }) {
    const reason = dto.reason?.trim();
    if (!reason) throw new BadRequestException('Please give a reason for the reset.');
    const caseDoc: any = await this.caseModel.findById(caseId);
    if (!caseDoc) throw new NotFoundException('Case not found');

    const n = dto.side === 'P1' ? 1 : 2;
    const slot = `preQuestionnaireUser${n}`;
    const ids = caseLawyerIds(caseDoc);
    const lawyerId = dto.side === 'P1' ? ids.p1 : ids.p2;
    if (!lawyerId) {
      throw new BadRequestException("This partner hasn't chosen a solicitor yet, so there is nothing to reset.");
    }
    const previous: any = await this.lawyerModel.findById(lawyerId).lean();
    const previousName = this.ilaNameOf(previous) ?? 'The solicitor';
    const started = await this.solicitorStartedWork(caseDoc, n, previous);
    if (started) {
      throw new BadRequestException(
        `${previousName} ${started}, so this selection can't be reset. Use Change a Partner's Lawyer if the solicitor must be replaced.`,
      );
    }

    const oldStatus = caseDoc.workflowStatus as string;
    const p = `p${n}`;
    const set: Record<string, any> = {
      [`${slot}.selectedLawyer`]: null,
      [`${slot}.selectedAt`]: null,
      [`assignedLawyerP${n}`]: null,
      [`${p}LawyerApproved`]: false,
      [`${p}LawyerApprovedAt`]: null,
    };
    // With one side open again, the pre-lawyer stage is no longer complete.
    const backToApproved = [
      CaseWorkflowStatus.PRE_LAWYER_COMPLETED,
      CaseWorkflowStatus.LAWYERS_ASSIGNED,
    ] as string[];
    if (backToApproved.includes(oldStatus)) {
      set.workflowStatus = CaseWorkflowStatus.CM_APPROVED;
      set.lawyersAssignedAt = null;
    }
    const history: PreQuestionnaireReset = {
      kind: 'lawyer-reset',
      at: new Date(),
      by: new Types.ObjectId(actor.id),
      byRole: actor.role,
      reason,
      previousLawyer: new Types.ObjectId(lawyerId),
      previousLawyerName: this.ilaNameOf(previous),
      previousSelectedAt: caseDoc[slot]?.selectedAt ?? null,
    };
    const updated = await this.caseModel.findOneAndUpdate(
      { _id: caseDoc._id, workflowStatus: oldStatus, [`${slot}.selectedLawyer`]: caseDoc[slot]?.selectedLawyer ?? null },
      { $set: set, $push: { [`${slot}.resetHistory`]: history } },
      { new: true },
    );
    if (!updated) {
      throw new BadRequestException('The case changed while you were doing this. Please reload and try again.');
    }

    const note = `Partner ${n}'s solicitor selection was reset (was ${previousName}) — ${reason}`;
    this.recordAudit({
      caseId,
      userId: actor.id,
      action: AuditAction.LAWYER_SELECTION_RESET,
      stage: 'Lawyer selection reset',
      notes: note,
      changedFields: {
        [`Partner ${n} lawyer`]: { old: previousName, new: 'Not chosen (partner to choose again)' },
        ...(set.workflowStatus ? { workflowStatus: { old: oldStatus, new: set.workflowStatus } } : {}),
      },
    });
    await this.createTimelineEntry(caseId, actor.id, 'LAWYER_SELECTION_RESET', note);

    const notified = await this.mailService
      .sendSolicitorSelectionReopened(updated, { side: dto.side, previousLawyer: previous, reason })
      .catch(() => ({ partner: false, lawyer: false }));
    return { success: true, status: updated.workflowStatus, notified };
  }

  /**
   * Reopen one partner's submitted pre-lawyer questionnaire so they can change
   * it and submit again. Their answers and chosen solicitor are kept.
   */
  async reopenPreQuestionnaire(caseId: string, dto: IlaResetDto, actor: { id: string; role?: string }) {
    const reason = dto.reason?.trim();
    if (!reason) throw new BadRequestException('Please give a reason for reopening the questionnaire.');
    const caseDoc: any = await this.caseModel.findById(caseId);
    if (!caseDoc) throw new NotFoundException('Case not found');

    const n = dto.side === 'P1' ? 1 : 2;
    const slot = `preQuestionnaireUser${n}`;
    if (!caseDoc[slot]?.submitted) {
      throw new BadRequestException("This partner hasn't submitted their questionnaire, so it is already open.");
    }
    const ids = caseLawyerIds(caseDoc);
    const lawyerId = dto.side === 'P1' ? ids.p1 : ids.p2;
    const lawyer: any = lawyerId ? await this.lawyerModel.findById(lawyerId).lean() : null;
    const started = await this.solicitorStartedWork(caseDoc, n, lawyer);
    if (started) {
      throw new BadRequestException(
        `${this.ilaNameOf(lawyer) ?? 'Their solicitor'} ${started}, so the questionnaire can't be reopened now.`,
      );
    }

    const oldStatus = caseDoc.workflowStatus as string;
    const set: Record<string, any> = {
      [`${slot}.submitted`]: false,
      [`${slot}.submittedAt`]: null,
      [`${slot}.submittedBy`]: null,
      [`${slot}.locked`]: false,
    };
    const backToApproved = [
      CaseWorkflowStatus.PRE_LAWYER_COMPLETED,
      CaseWorkflowStatus.LAWYERS_ASSIGNED,
    ] as string[];
    if (backToApproved.includes(oldStatus)) {
      set.workflowStatus = CaseWorkflowStatus.CM_APPROVED;
      set.lawyersAssignedAt = null;
    }
    const history: PreQuestionnaireReset = {
      kind: 'questionnaire-reopened',
      at: new Date(),
      by: new Types.ObjectId(actor.id),
      byRole: actor.role,
      reason,
      previousSubmittedAt: caseDoc[slot]?.submittedAt ?? null,
    };
    const updated = await this.caseModel.findOneAndUpdate(
      { _id: caseDoc._id, workflowStatus: oldStatus, [`${slot}.submitted`]: true },
      { $set: set, $push: { [`${slot}.resetHistory`]: history } },
      { new: true },
    );
    if (!updated) {
      throw new BadRequestException('The case changed while you were doing this. Please reload and try again.');
    }

    const note = `Partner ${n}'s pre-lawyer questionnaire was reopened — ${reason}`;
    this.recordAudit({
      caseId,
      userId: actor.id,
      action: AuditAction.QUESTIONNAIRE_REOPENED,
      stage: 'Pre-lawyer questionnaire reopened',
      notes: note,
      changedFields: {
        [`Partner ${n} questionnaire`]: { old: 'Submitted', new: 'Reopened' },
        ...(set.workflowStatus ? { workflowStatus: { old: oldStatus, new: set.workflowStatus } } : {}),
      },
    });
    await this.createTimelineEntry(caseId, actor.id, 'PRE_LAWYER_QUESTIONNAIRE_REOPENED', note);

    const notified = await this.mailService
      .sendPreLawyerQuestionnaireReopened(updated, { side: dto.side, reason })
      .catch(() => false);
    return { success: true, status: updated.workflowStatus, notified: { partner: notified } };
  }

  async assignLawyers(
    caseId: string,
    dto: AssignLawyersDto,
    userId: string,
  ) {
    if (
      dto.p1LawyerId === dto.p2LawyerId
    ) {
      throw new BadRequestException(
        'Lawyers must be different',
      );
    }

    const caseDoc =
      await this.caseModel
        .findById(caseId)
        .populate('owner')
        .populate('invitedUser');

    if (!caseDoc) {
      throw new NotFoundException();
    }

    const [p1Lawyer, p2Lawyer] =
      await Promise.all([
        this.lawyerModel.findById(
          dto.p1LawyerId,
        ),
        this.lawyerModel.findById(
          dto.p2LawyerId,
        ),
      ]);

    if (!p1Lawyer || !p2Lawyer) {
      throw new BadRequestException(
        'Lawyer not found',
      );
    }
    if (firmIdOf(p1Lawyer) && firmIdOf(p1Lawyer) === firmIdOf(p2Lawyer)) {
      throw new BadRequestException('The two lawyers must be from different firms.');
    }


    caseDoc.assignedLawyerP1 =
      new Types.ObjectId(dto.p1LawyerId);

    caseDoc.assignedLawyerP2 =
      new Types.ObjectId(dto.p2LawyerId);

    caseDoc.workflowStatus =
      CaseWorkflowStatus.LAWYERS_ASSIGNED;

    caseDoc.lawyersAssignedAt =
      new Date();

    caseDoc.lawyersAssignedBy =
      new Types.ObjectId(userId);

    await caseDoc.save();

    // Create the lawyer-stage baseline (no-op when re-assigning lawyers)
    await this.agreementService.ensureLawyerStageInitialized(
      caseId,
      userId,
    );

    this.recordAudit({
      caseId,
      userId,
      action: AuditAction.LAWYERS_ASSIGNED,
      stage: 'Lawyers assigned',
      notes: `P1: ${(p1Lawyer as any)?.name ?? dto.p1LawyerId}; P2: ${(p2Lawyer as any)?.name ?? dto.p2LawyerId}`,
      changedFields: {
        assignedLawyerP1: { old: null, new: dto.p1LawyerId },
        assignedLawyerP2: { old: null, new: dto.p2LawyerId },
      },
    });

    await this.createTimelineEntry(
      caseId,
      userId,
      'LAWYERS_ASSIGNED',
    );

    await this.mailService.sendLawyerAssignedNotification(
      caseDoc,
      p1Lawyer,
      p2Lawyer,
    );

    return caseDoc;
  }


  async addNote(
    caseId: string,
    dto: CreateNoteDto,
    userId: string,
  ) {
    const note =
      await this.noteModel.create({
        caseId: new Types.ObjectId(caseId),
        category: dto.category,
        note: dto.note,
        createdBy: new Types.ObjectId(userId),
      });

    this.recordAudit({
      caseId,
      userId,
      action: AuditAction.NOTE_CREATED,
      entityType: 'CaseManagerNote',
      entityId: note._id as any,
      stage: 'Case manager notes',
      notes: dto.category ? `${dto.category} note added` : 'Note added',
    });

    await this.createTimelineEntry(
      caseId,
      userId,
      'NOTE_ADDED',
    );

    return note;
  }

  async getNotes(caseId: string) {
    return this.noteModel
      .find({
        caseId: new Types.ObjectId(caseId),
        isActive: true,
      })
      .populate('createdBy')
      .sort({
        createdAt: -1,
      });
  }

  async deleteNote(
    caseId: string,
    noteId: string,
    userId: string,
  ) {
    await this.noteModel.findByIdAndUpdate(
      noteId,
      {
        isActive: false,
      },
    );

    await this.createAuditLog(
      caseId,
      userId,
      'NOTE_DELETED',
    );

    return {
      success: true,
    };
  }

  private async createTimelineEntry(
    caseId: string,
    userId: string,
    action: string,
    notes?: string,
  ) {
    return this.timelineModel.create({
      caseId: new Types.ObjectId(caseId),
      performedBy: new Types.ObjectId(userId),
      action,
      notes,
    });
  }

  private async createAuditLog(
    caseId: string,
    userId: string,
    action: string,
    notes?: string,
  ) {
    this.recordAudit({
      caseId,
      userId,
      action: CM_LEGACY_AUDIT_ACTIONS[action] ?? AuditAction.OTHER,
      stage: action,
      notes,
    });

    return this.auditLogModel.create({
      caseId: new Types.ObjectId(caseId),
      userId: new Types.ObjectId(userId),
      action,
      notes,
    });
  }
  async uploadDocument(
    caseId: string,
    file: Express.Multer.File | undefined,
    userId: string,
    about: { category?: DocumentCategory; side?: LawyerSide } = {},
  ) {
    const document = await this.caseFiles.store(caseId, file, userId, {
      category: DocumentCategory.CM_ATTACHMENT,
      ...about,
    });

    this.recordAudit({
      caseId,
      userId,
      action: AuditAction.DOCUMENT_UPLOADED,
      module: AuditModuleName.S3,
      entityType: 'CaseDocument',
      entityId: (document as any)._id,
      stage: 'Case documents',
      notes: document.originalName,
    });

    await this.createTimelineEntry(
      caseId,
      userId,
      'DOCUMENT_UPLOADED',
    );

    return document;
  }

  getDocuments(caseId: string, actor: any) {
    return this.caseFiles.list(caseId, actor);
  }

  openDocument(caseId: string, documentId: string, actor: any) {
    return this.caseFiles.open(caseId, documentId, actor);
  }

  async deleteDocument(
    caseId: string,
    documentId: string,
    actor: any,
  ) {
    await this.caseFiles.remove(caseId, documentId, actor);

    await this.createAuditLog(
      caseId,
      actor.id,
      'DOCUMENT_DELETED',
    );

    return {
      success: true,
    };
  }

  async createVersion(
    caseId: string,
    dto: CreateVersionDto,
    userId: string,
  ) {
    const caseDoc =
      await this.caseModel.findById(caseId);

    if (!caseDoc) {
      throw new NotFoundException(
        'Case not found',
      );
    }

    const versionNo =
      (caseDoc.totalVersions || 0) + 1;

    const version =
      await this.versionModel.create({
        caseId:
          new Types.ObjectId(caseId),

        versionNumber:
          `V${versionNo}`,

        versionType:
          'CASE',

        snapshot:
          dto.updatedVersion,

        changeReason:
          dto.changeReason,

        createdBy:
          new Types.ObjectId(userId),
      });

    const changes =
      this.generateChangeSet(
        dto.previousVersion,
        dto.updatedVersion,
      );

    for (const change of changes) {
      await this.changeSetModel.create({
        caseId:
          new Types.ObjectId(caseId),

        fromVersion:
          `V${versionNo - 1}`,

        toVersion:
          `V${versionNo}`,

        field:
          change.field,

        previousValue:
          change.previousValue,

        newValue:
          change.newValue,

        action:
          change.action,
      });
    }

    caseDoc.totalVersions =
      versionNo;

    caseDoc.currentVersion =
      versionNo;

    await caseDoc.save();

    return version;
  }


  async getVersions(
    caseId: string,
  ) {
    return this.versionModel
      .find({
        caseId:
          new Types.ObjectId(caseId),
      })
      .populate('createdBy')
      .sort({
        createdAt: -1,
      });
  }


  async getVersion(
    caseId: string,
    versionId: string,
  ) {
    return this.versionModel.findById(
      versionId,
    );
  }

  async compareVersions(
    caseId: string,
    from: string,
    to: string,
  ) {
    return this.changeSetModel.find({
      caseId:
        new Types.ObjectId(caseId),

      fromVersion: from,
      toVersion: to,
    });
  }

  async getChangeSets(
    caseId: string,
  ) {
    return this.changeSetModel.find({
      caseId:
        new Types.ObjectId(caseId),
    });
  }

  async agreementVersions(
    caseId: string,
  ) {
    return this.agreementVersionModel
      .find({
        caseId:
          new Types.ObjectId(caseId),
      })
      .sort({
        createdAt: -1,
      });
  }

  async uploadAgreement(
    caseId: string,
    file: any,
    userId: string,
  ) {
    const count =
      await this.agreementVersionModel.countDocuments(
        {
          caseId:
            new Types.ObjectId(caseId),
        },
      );

    return this.agreementVersionModel.create({
      caseId:
        new Types.ObjectId(caseId),

      version:
        `V${count + 1}`,

      fileUrl:
        file?.path ??
        file?.filename,

      uploadedBy:
        new Types.ObjectId(userId),
    });
  }

  async compareAgreements(
    caseId: string,
    left: string,
    right: string,
  ) {
    const first =
      await this.agreementVersionModel.findOne({
        caseId:
          new Types.ObjectId(caseId),

        version: left,
      });

    const second =
      await this.agreementVersionModel.findOne({
        caseId:
          new Types.ObjectId(caseId),

        version: right,
      });

    return {
      left: first,
      right: second,
    };
  }

  async timeline(
    caseId: string,
  ) {
    return this.timelineModel
      .find({
        caseId:
          new Types.ObjectId(caseId),
      })
      .populate('performedBy')
      .sort({
        createdAt: -1,
      });
  }

  // The case's audit trail, from the audit-log module. The older
  // case_audit_logs rows are mirrored into it, so this is the whole story.
  async auditLog(
    caseId: string,
    options?: { limit?: number; skip?: number },
  ) {
    return this.auditLogService.getCaseTimeline(caseId, options);
  }


  async archiveCase(
    caseId: string,
    userId: string,
  ) {
    const caseDoc =
      await this.caseModel.findById(
        caseId,
      );

    if (!caseDoc) {
      throw new NotFoundException(
        'Case not found',
      );
    }

    caseDoc.workflowStatus =
      CaseWorkflowStatus.ARCHIVED;

    caseDoc.archivedAt =
      new Date();

    await caseDoc.save();

    await this.createAuditLog(
      caseId,
      userId,
      'CASE_ARCHIVED',
    );

    return caseDoc;
  }


  async completedCases(
    userId: string,
  ) {
    return userId;
  }


  async readyForArchive(
    userId: string,
  ) {
    return this.caseModel.find({
      readyForArchive: true,
    });
  }

  async getCasesByStatus(
    userId: string,
    status: string,
    role?: string,
  ) {
    // Every case at this stage, whoever it is assigned to.
    return this.caseModel
      .find({ workflowStatus: status })
      .populate('owner invitedUser assignedCaseManager')
      .sort({ createdAt: -1 })
      .exec();
  }

  async getAllCases(userId: string, role?: string) {
    // Every case, from not paid through completed / archived. The Cases page
    // narrows them with its own stage, payment and case-manager filters.
    return this.caseModel
      .find({})
      .populate('owner invitedUser assignedCaseManager')
      .sort({ createdAt: -1 })
      .exec();
  }
}