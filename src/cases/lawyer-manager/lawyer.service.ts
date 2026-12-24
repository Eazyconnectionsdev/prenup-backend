// src/lawyer/lawyer.service.ts

import {
  Injectable,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';

import { InjectModel } from '@nestjs/mongoose';
import { AuditLogService } from '../../common/audit-log/audit-log.service';
import { AuditAction, AuditModule } from '../../common/audit-log/enum/audit-action.enum';
import {
  LawyerSide,
  assignedLawyerFilter,
  redactPreQuestionnaires,
  visiblePreQuestionnaireSides,
} from '../case-access.util';
import { sideFor, toAssignmentRow } from './lawyer-assignment';
import mongoose from 'mongoose';
import { S3Service } from '../../common/s3.service';


import {
  Model,
  Types,
} from 'mongoose';

import * as bcrypt from 'bcrypt';

// =====================================================
// MAIN SCHEMAS
// =====================================================

import {
  Lawyer,
  LawyerDocument,
} from '../schemas/lawyer.schema';

import {
  Company,
  CompanyDocument,
} from '../schemas/company.schema';

import {
  User,
  UserDocument,
} from '../../users/schemas/user.schema';

import {
  Case,
  CaseWorkflowStatus,
} from '../schemas/case.schema';

// =====================================================
// CASE MANAGER SCHEMAS
// =====================================================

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

// =====================================================
// DTOs
// =====================================================

import {
  CreateNoteDto,
} from '../case-manager/dto/create-note.dto';

import {
  CreateVersionDto,
} from '../case-manager/dto/create-version.dto';

type CreateLawyerPayload = Partial<Lawyer> & {
  acceptedTerms?: boolean;
  marketingConsent?: boolean;
};

@Injectable()
export class LawyerService {
  constructor(

    // ===================================================
    // LAWYER
    // ===================================================

    @InjectModel(Lawyer.name)
    private readonly lawyerModel:
      Model<LawyerDocument>,

    // ===================================================
    // COMPANY
    // ===================================================

    @InjectModel(Company.name)
    private readonly companyModel:
      Model<CompanyDocument>,

    // ===================================================
    // USER
    // ===================================================

    @InjectModel(User.name)
    private readonly userModel:
      Model<UserDocument>,

    // ===================================================
    // CASE
    // ===================================================

    @InjectModel(Case.name)
    private readonly caseModel:
      Model<Case>,

    // ===================================================
    // NOTES
    // ===================================================

    @InjectModel(CaseManagerNote.name)
    private readonly noteModel:
      Model<CaseManagerNote>,

    // ===================================================
    // DOCUMENTS
    // ===================================================

    private readonly caseFiles: CaseFilesService,

    // ===================================================
    // VERSIONS
    // ===================================================

    @InjectModel(CaseVersion.name)
    private readonly versionModel:
      Model<CaseVersion>,

    // ===================================================
    // TIMELINE
    // ===================================================

    @InjectModel(CaseTimeline.name)
    private readonly timelineModel:
      Model<CaseTimeline>,

    // ===================================================
    // AUDIT LOG
    // ===================================================

    private readonly auditLogService: AuditLogService,

    @InjectModel(CaseAuditLog.name)
    private readonly auditLogModel:
      Model<CaseAuditLog>,

    // ===================================================
    // AGREEMENTS
    // ===================================================

    @InjectModel(LEGACY_AGREEMENT_VERSION_MODEL)
    private readonly agreementVersionModel:
      Model<AgreementVersion>,

    // ===================================================
    // CHANGESETS
    // ===================================================

    @InjectModel(CaseChangeSet.name)
    private readonly changeSetModel:
      Model<CaseChangeSet>,

    private readonly s3Service: S3Service,

  ) { }

  /** A lawyer's profile photo, for clients choosing a solicitor. */
  async getPhoto(lawyerId: string) {
    if (!Types.ObjectId.isValid(lawyerId)) {
      throw new BadRequestException('Invalid lawyer ID');
    }
    const lawyer: any = await this.lawyerModel
      .findById(lawyerId, 'photoKey photoMimeType status')
      .lean()
      .exec();
    if (!lawyer?.photoKey || lawyer.status === 'archived') {
      throw new NotFoundException('No photo');
    }
    const buffer = await this.s3Service.getFromBucket(lawyer.photoKey);
    return {
      buffer,
      mimeType: (lawyer.photoMimeType as string) || 'application/octet-stream',
    };
  }

  // =====================================================
  // CASE AUDIT TRAIL
  // =====================================================

  /**
   * A lawyer-stage event in the case's audit trail (the Audit Log tab). The
   * timeline and case_audit_logs records written alongside are unchanged.
   * Never fails the action it records.
   */
  private async auditLawyerEvent(
    c: any,
    userId: string,
    action: AuditAction,
    notes: string,
    opts: {
      stage?: string;
      entityType?: string;
      entityId?: any;
      changedFields?: Record<string, { old: any; new: any }>;
    } = {},
  ) {
    if (!c?._id) return;
    await this.auditLogService.log({
      module: AuditModule.LAWYER,
      entityType: opts.entityType ?? 'Case',
      entityId: opts.entityId ?? c._id,
      caseId: c._id,
      action,
      userId,
      stage: opts.stage ?? 'Lawyer review',
      notes,
      changedFields: opts.changedFields,
    });
  }

  /** "Jane Doe (Partner 1), lawyer John Smith" for one side of a case. */
  private async sideLabel(c: any, side: 'P1' | 'P2'): Promise<string> {
    try {
      const userId = side === 'P1' ? c.owner : c.invitedUser;
      const lawyerId = side === 'P1' ? c.assignedLawyerP1 : c.assignedLawyerP2;
      const [u, l]: any[] = await Promise.all([
        userId ? this.userModel.findById(userId).select('firstName lastName email').lean() : null,
        lawyerId ? this.lawyerModel.findById(lawyerId).select('name firstName lastName').lean() : null,
      ]);
      const person =
        (u && ([u.firstName, u.lastName].filter(Boolean).join(' ').trim() || u.email)) ||
        (side === 'P2' && c.invitedEmail) ||
        null;
      const lawyer = l && (l.name || [l.firstName, l.lastName].filter(Boolean).join(' ').trim());
      const partner = side === 'P1' ? 'Partner 1' : 'Partner 2';
      return `${person ? `${person} (${partner})` : partner}${lawyer ? `, lawyer ${lawyer}` : ''}`;
    } catch {
      return side === 'P1' ? 'Partner 1' : 'Partner 2';
    }
  }

  /** The agreement version the lawyers are working on, e.g. "V3.2". */
  private async currentAgreementVersion(caseId: any): Promise<string | null> {
    try {
      const model = this.caseModel.db.models['AgreementVersion'];
      if (!model) return null;
      const v: any = await model
        .findOne({ caseId: new Types.ObjectId(String(caseId)) })
        .sort({ majorVersion: -1, minorVersion: -1 })
        .select('majorVersion minorVersion')
        .lean();
      return v ? `V${v.majorVersion}.${v.minorVersion}` : null;
    } catch {
      return null;
    }
  }

  // =====================================================
  // HELPERS
  // =====================================================

  private normalizeEmail(
    email?: string,
  ): string | undefined {
    if (!email) {
      return undefined;
    }

    return email
      .trim()
      .toLowerCase();
  }

  private generateTemporaryPassword(): string {
    const random =
      Math.random()
        .toString(36)
        .substring(2, 10);

    return `Lawyer@${random}#`;
  }

  // =====================================================
  // LAWYER IDENTITY
  // =====================================================

  /**
   * Every id a case can name this signed-in lawyer by.
   *
   * A case points at the Lawyer *profile* (see case.schema: ref 'Lawyer'), but
   * the caller only ever gives us their *login* (User) id, and the link between
   * the two may be recorded on either side (`User.lawyerProfile`,
   * `Lawyer.user`, legacy `Lawyer.userId`). Older data may also hold the login
   * id directly. So collect all of them and match with `$in` — matching the
   * login id alone returns nothing, which is why the lawyer portal showed an
   * empty case list.
   *
   * Mirrors `isAssignedLawyer` in ../case-access.util, which the per-case guard
   * uses, so the list and the guard agree on what "assigned to me" means.
   */
  private async resolveLawyerIds(
    userId: string,
  ): Promise<Types.ObjectId[]> {
    if (
      !userId ||
      !mongoose.isValidObjectId(userId)
    ) {
      throw new BadRequestException(
        `Invalid user ID: "${userId}"`,
      );
    }

    const uid =
      new Types.ObjectId(
        String(userId),
      );

    const ids = new Map<
      string,
      Types.ObjectId
    >([[String(uid), uid]]);

    const add = (value: any) => {
      if (
        !value ||
        !mongoose.isValidObjectId(value)
      ) {
        return;
      }

      const key = String(value);

      if (!ids.has(key)) {
        ids.set(
          key,
          new Types.ObjectId(key),
        );
      }
    };

    const [user, profiles] =
      await Promise.all([
        this.userModel
          .findById(uid)
          .select('lawyerProfile')
          .lean()
          .exec(),

        this.lawyerModel
          .find({
            $or: [
              { user: uid },
              { userId: uid },
            ],
          })
          .select('_id')
          .lean()
          .exec(),
      ]);

    add((user as any)?.lawyerProfile);

    (profiles as any[]).forEach(
      (p) => add(p?._id),
    );

    return [...ids.values()];
  }

  private async assignedCaseFilter(
    userId: string,
  ): Promise<Record<string, any>> {
    const ids =
      await this.resolveLawyerIds(
        userId,
      );

    return assignedLawyerFilter(ids);
  }

  /**
   * Counts a lawyer's own cases: their assignment, plus whatever else the
   * caller is asking about, without the two `$or`s overwriting each other.
   */
  private async countMine(
    assigned: Record<string, any>,
    criteria: Record<string, any>,
  ): Promise<number> {
    return this.caseModel
      .countDocuments({
        $and: [assigned, criteria],
      })
      .exec();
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

          previousValue:
            oldValue,

          newValue:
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

  // =====================================================
  // LAWYER MANAGEMENT
  // =====================================================

  // =====================================================
  // SEED LAWYERS
  // =====================================================

  async seedInitialLawyersIfEmpty() {
    const count =
      await this.lawyerModel
        .countDocuments()
        .exec();

    if (count > 0) {
      return {
        seeded: false,
        count,
        message:
          'Lawyers already exist',
      };
    }

    // ---------------------------------------------------
    // FIND DEFAULT COMPANY
    // ---------------------------------------------------

    let defaultCompany =
      await this.companyModel
        .findOne({
          name: 'Default Company',
        })
        .exec();

    // ---------------------------------------------------
    // CREATE DEFAULT COMPANY
    // ---------------------------------------------------

    if (!defaultCompany) {
      defaultCompany =
        await this.companyModel.create({
          name: 'Default Company',
        });
    }

    // ---------------------------------------------------
    // SEED LAWYERS
    // ---------------------------------------------------

    const lawyers = [
      {
        externalId: '1',
        name: 'Flavia Lamia',
        priceText:
          '£300 including VAT/VAT exempt',
        avatarUrl:
          'https://i.pravatar.cc/200?img=32',
        directEmail:
          'flavia.lamia@example.com',
      },

      {
        externalId: '2',
        name: 'Lisa Smith',
        priceText:
          '£300 including VAT/VAT exempt',
        avatarUrl:
          'https://i.pravatar.cc/200?img=12',
        directEmail:
          'lisa.smith@example.com',
      },

      {
        externalId: '3',
        name: 'Karen Weiner',
        priceText:
          '£300 including VAT/VAT exempt',
        avatarUrl:
          'https://i.pravatar.cc/200?img=56',
        directEmail:
          'karen.weiner@example.com',
      },

      {
        externalId: '4',
        name: 'Kye Herbert',
        priceText:
          '£300 including VAT/VAT exempt',
        avatarUrl:
          'https://i.pravatar.cc/200?img=14',
        directEmail:
          'kye.herbert@example.com',
      },

      {
        externalId: '5',
        name: 'Carol Wright',
        priceText:
          '£300 including VAT/VAT exempt',
        avatarUrl:
          'https://i.pravatar.cc/200?img=24',
        directEmail:
          'carol.wright@example.com',
      },

      {
        externalId: '6',
        name: 'Corinne Parke',
        priceText:
          '£300 + VAT',
        avatarUrl:
          'https://i.pravatar.cc/200?img=6',
        directEmail:
          'corinne.parke@example.com',
      },

      {
        externalId: '7',
        name: 'Richard Buxton',
        priceText:
          '£300 + VAT',
        avatarUrl:
          'https://i.pravatar.cc/200?img=18',
        directEmail:
          'richard.buxton@example.com',
      },

      {
        externalId: '9',
        name: 'Bethan Hill-Howells',
        priceText:
          '£300 + VAT',
        avatarUrl:
          'https://i.pravatar.cc/200?img=10',
        directEmail:
          'bethan.hill@example.com',
      },

      {
        externalId: '10',
        name: 'Helen Boynton',
        priceText:
          '£300 + VAT',
        avatarUrl:
          'https://i.pravatar.cc/200?img=52',
        directEmail:
          'helen.boynton@example.com',
      },
    ];

    const documents =
      lawyers.map((lawyer) => ({
        ...lawyer,

        company:
          defaultCompany!._id,

        status:
          'available',

        createdBy:
          'system',
      }));

    await this.lawyerModel
      .insertMany(documents);

    return {
      seeded: true,
      count: documents.length,
    };
  }

  // =====================================================
  // CREATE LAWYER + USER LOGIN
  // =====================================================

  async create(
    companyId: string,

    payload: CreateLawyerPayload,
    password?: string,
  ) {
    if (
      !Types.ObjectId.isValid(
        companyId,
      )
    ) {
      throw new BadRequestException(
        'Invalid companyId',
      );
    }

    const company =
      await this.companyModel
        .findById(companyId)
        .exec();

    if (!company) {
      throw new NotFoundException(
        'Company not found',
      );
    }

    if (
      !payload.name?.trim()
    ) {
      throw new BadRequestException(
        'Lawyer name is required',
      );
    }

    // ---------------------------------------------------
    // EMAIL
    // ---------------------------------------------------

    const email =
      this.normalizeEmail(
        payload.directEmail ||
        payload.publicEmail,
      );

    if (!email) {
      throw new BadRequestException(
        'Lawyer email is required for login',
      );
    }

    // ---------------------------------------------------
    // DUPLICATE LAWYER
    // ---------------------------------------------------

    const existingLawyer =
      await this.lawyerModel
        .findOne({
          name:
            payload.name.trim(),

          company:
            company._id,
        })
        .exec();

    if (existingLawyer) {
      throw new BadRequestException(
        'Lawyer already exists for this company',
      );
    }

    // ---------------------------------------------------
    // DUPLICATE USER
    // ---------------------------------------------------

    const existingUser =
      await this.userModel
        .findOne({
          email,
        })
        .exec();

    if (existingUser) {
      throw new BadRequestException(
        'A user with this email already exists',
      );
    }

    // ---------------------------------------------------
    // PASSWORD
    // ---------------------------------------------------

    const temporaryPassword =
      password ||
      this.generateTemporaryPassword();

    const passwordHash =
      await bcrypt.hash(
        temporaryPassword,
        12,
      );

    // ---------------------------------------------------
    // NAME
    // ---------------------------------------------------

    const nameParts =
      payload.name
        .trim()
        .split(/\s+/);

    const firstName =
      nameParts.shift() || '';

    const lastName =
      nameParts.join(' ');

    // ---------------------------------------------------
    // CREATE USER
    // ---------------------------------------------------

    const user =
      await this.userModel.create({
        email,

        passwordHash,

        firstName,

        lastName,

        role: 'lawyer',

        acceptedTerms:
          payload.acceptedTerms ?? true,

        marketingConsent:
          payload.marketingConsent ?? false,

        emailVerified: true,
      });

    try {
      // -------------------------------------------------
      // CREATE LAWYER
      // -------------------------------------------------

      const lawyer =
        await this.lawyerModel.create({
          ...payload,

          name:
            payload.name.trim(),

          directEmail:
            payload.directEmail ||
            email,

          company:
            company._id,

          user:
            user._id,

          createdBy:
            'admin',
        });

      return {
        lawyer,

        user: {
          id: user._id,
          email: user.email,
          role: user.role,
        },

        temporaryPassword,
      };
    } catch (error) {
      // -------------------------------------------------
      // ROLLBACK USER
      // -------------------------------------------------

      await this.userModel
        .findByIdAndDelete(
          user._id,
        )
        .exec();

      throw error;
    }
  }

  // =====================================================
  // CREATE LOGIN FOR EXISTING LAWYER
  // =====================================================

  async createLoginAccount(
    lawyerId: string,
    email: string,
    password?: string,
  ) {
    if (
      !Types.ObjectId.isValid(
        lawyerId,
      )
    ) {
      throw new BadRequestException(
        'Invalid lawyer ID',
      );
    }

    const lawyer =
      await this.lawyerModel
        .findById(lawyerId)
        .exec();

    if (!lawyer) {
      throw new NotFoundException(
        'Lawyer not found',
      );
    }

    if (lawyer.user) {
      throw new BadRequestException(
        'This lawyer already has a login account',
      );
    }

    const normalizedEmail =
      this.normalizeEmail(email);

    if (!normalizedEmail) {
      throw new BadRequestException(
        'Email is required',
      );
    }

    const existingUser =
      await this.userModel
        .findOne({
          email:
            normalizedEmail,
        })
        .exec();

    if (existingUser) {
      throw new BadRequestException(
        'A user with this email already exists',
      );
    }

    const temporaryPassword =
      password ||
      this.generateTemporaryPassword();

    const passwordHash =
      await bcrypt.hash(
        temporaryPassword,
        12,
      );

    const nameParts =
      lawyer.name
        .trim()
        .split(/\s+/);

    const firstName =
      nameParts.shift() || '';

    const lastName =
      nameParts.join(' ');

    const user =
      await this.userModel.create({
        email:
          normalizedEmail,

        passwordHash,

        firstName,

        lastName,

        role: 'lawyer',

        emailVerified: false,
      });

    try {
      lawyer.user =
        user._id;

      lawyer.directEmail =
        normalizedEmail;

      await lawyer.save();

      return {
        lawyer,

        user: {
          id: user._id,
          email: user.email,
          role: user.role,
        },

        temporaryPassword,
      };
    } catch (error) {
      await this.userModel
        .findByIdAndDelete(
          user._id,
        )
        .exec();

      throw error;
    }
  }

  // =====================================================
  // LIST LAWYERS
  // =====================================================

  async listAll() {
    return this.lawyerModel
      .find()
      .populate(
        'company',
        'name vatStatus',
      )
      .populate(
        'user',
        'email firstName lastName role emailVerified',
      )
      .sort({
        createdAt: -1,
      })
      .lean()
      .exec();
  }

  // =====================================================
  // FIND LAWYER
  // =====================================================

  async findById(
    id: string,
  ) {
    if (
      !Types.ObjectId.isValid(id)
    ) {
      throw new BadRequestException(
        'Invalid lawyer ID',
      );
    }

    const lawyer =
      await this.lawyerModel
        .findById(id)
        .populate(
          'company',
          'name',
        )
        .populate(
          'user',
          'email firstName lastName role emailVerified',
        )
        .exec();

    if (!lawyer) {
      throw new NotFoundException(
        'Lawyer not found',
      );
    }

    return lawyer;
  }

  // =====================================================
  // FIND LAWYER BY USER ID
  // =====================================================

  async findByUserId(
    userId: string,
  ) {
    if (
      !Types.ObjectId.isValid(
        userId,
      )
    ) {
      throw new BadRequestException(
        'Invalid user ID',
      );
    }

    const lawyer =
      await this.lawyerModel
        .findOne({
          user:
            new Types.ObjectId(
              userId,
            ),
        })
        .populate(
          'company',
          'name',
        )
        .populate(
          'user',
          'email firstName lastName role emailVerified',
        )
        .lean()
        .exec();

    if (!lawyer) {
      throw new NotFoundException(
        'Lawyer profile not found for this user',
      );
    }

    return lawyer;
  }

  // =====================================================
  // UPDATE LAWYER
  // =====================================================

  async update(
    lawyerId: string,
    payload: Partial<Lawyer>,
  ) {
    if (
      !Types.ObjectId.isValid(
        lawyerId,
      )
    ) {
      throw new BadRequestException(
        'Invalid lawyer ID',
      );
    }

    const lawyer =
      await this.lawyerModel
        .findById(lawyerId);

    if (!lawyer) {
      throw new NotFoundException(
        'Lawyer not found',
      );
    }

    // Don't accidentally change relationships
    delete (payload as any).user;
    delete (payload as any).userId;
    delete (payload as any).company;

    Object.assign(
      lawyer,
      payload,
    );

    return lawyer.save();
  }

  // =====================================================
  // UPDATE LAWYER STATUS
  // =====================================================

  async updateStatus(
    lawyerId: string,
    status:
      | 'available'
      | 'unavailable'
      | 'archived',
  ) {
    if (
      !Types.ObjectId.isValid(
        lawyerId,
      )
    ) {
      throw new BadRequestException(
        'Invalid lawyer ID',
      );
    }

    const lawyer =
      await this.lawyerModel
        .findById(lawyerId);

    if (!lawyer) {
      throw new NotFoundException(
        'Lawyer not found',
      );
    }

    lawyer.status =
      status;

    return lawyer.save();
  }

  // =====================================================
  // DELETE LAWYER
  // =====================================================

  async remove(
    lawyerId: string,
  ) {
    if (
      !Types.ObjectId.isValid(
        lawyerId,
      )
    ) {
      throw new BadRequestException(
        'Invalid lawyer ID',
      );
    }

    const lawyer =
      await this.lawyerModel
        .findById(lawyerId);

    if (!lawyer) {
      throw new NotFoundException(
        'Lawyer not found',
      );
    }

    await this.lawyerModel
      .findByIdAndDelete(
        lawyerId,
      )
      .exec();

    return {
      success: true,

      message:
        'Lawyer deleted successfully',
    };
  }

  // =====================================================
  // DASHBOARD
  // =====================================================

  async dashboard(
    userId: string,
  ) {
    // Every count below is restricted to the cases this lawyer is assigned to,
    // so the portal reports the caller's own workload and not the whole firm's.
    const assigned =
      await this.assignedCaseFilter(
        userId,
      );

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

      // TOTAL

      this.caseModel
        .countDocuments(assigned)
        .exec(),

      // PARTNER

      this.countMine(assigned, {
        workflowStatus:
          CaseWorkflowStatus.DRAFT,

        partnerInvited: false,
      }),

      this.countMine(assigned, {
        workflowStatus:
          CaseWorkflowStatus.DRAFT,

        partnerInvited: true,
      }),

      // CM REVIEW

      this.countMine(assigned, {
        workflowStatus:
          CaseWorkflowStatus.DRAFT,

        cmReturnReason: {
          $exists: true,
          $ne: null,
        },
      }),

      this.countMine(assigned, {
        workflowStatus:
          CaseWorkflowStatus.COUPLE_SUBMITTED,
      }),

      // PRE LAWYER

      this.countMine(assigned, {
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

      this.countMine(assigned, {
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

      // CLIENT CONFIRMATION

      this.countMine(assigned, {
        workflowStatus:
          CaseWorkflowStatus.LAWYER_REVIEW,

        $or: [
          { p1Confirmed: false },

          {
            p1Confirmed: {
              $exists: false,
            },
          },
        ],
      }),

      this.countMine(assigned, {
        workflowStatus:
          CaseWorkflowStatus.LAWYER_REVIEW,

        $or: [
          { p2Confirmed: false },

          {
            p2Confirmed: {
              $exists: false,
            },
          },
        ],
      }),

      // ILA

      this.countMine(assigned, {
        workflowStatus:
          CaseWorkflowStatus.LAWYER_ILA_PENDING,

        $or: [
          { p1ILACompleted: false },

          {
            p1ILACompleted: {
              $exists: false,
            },
          },
        ],
      }),

      this.countMine(assigned, {
        workflowStatus:
          CaseWorkflowStatus.LAWYER_ILA_PENDING,

        $or: [
          { p2ILACompleted: false },

          {
            p2ILACompleted: {
              $exists: false,
            },
          },
        ],
      }),

      // COMPLETED

      this.countMine(assigned, {
        workflowStatus:
          CaseWorkflowStatus.COMPLETED,
      }),

      // ARCHIVE

      this.countMine(assigned, {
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
        total:
          completedCases,

        executionPackGenerated:
          completedCases,
      },

      readyForArchive: {
        total:
          readyForArchive,
      },
    };
  }

  // =====================================================
  // DASHBOARD STAGE SUMMARY
  // =====================================================

  async stageSummary(
    userId: string,
  ) {
    // Scoped to the caller's assigned cases, same as `dashboard`.
    const assigned =
      await this.assignedCaseFilter(
        userId,
      );

    const [
      lawyersAssigned,
      review,
      ila,
      signoff,
      completed,
    ] = await Promise.all([
      this.countMine(assigned, {
        workflowStatus:
          CaseWorkflowStatus.LAWYERS_ASSIGNED,
      }),

      this.countMine(assigned, {
        workflowStatus:
          CaseWorkflowStatus.LAWYER_REVIEW,
      }),

      this.countMine(assigned, {
        workflowStatus:
          CaseWorkflowStatus.LAWYER_ILA_PENDING,
      }),

      this.countMine(assigned, {
        workflowStatus:
          CaseWorkflowStatus.LAWYER_SIGNOFF_COMPLETE,
      }),

      this.countMine(assigned, {
        workflowStatus:
          CaseWorkflowStatus.COMPLETED,
      }),
    ]);

    return {
      lawyersAssigned,
      review,
      ila,
      signoff,
      completed,
    };
  }

  // =====================================================
  // CASE OVERVIEW
  // =====================================================

  async caseOverview(
    caseId: string,
    actor?: { id?: any; _id?: any; role?: string },
  ) {
    if (!mongoose.isValidObjectId(caseId)) {
      throw new BadRequestException(
        `Invalid case ID: "${caseId}"`,
      );
    }

    const caseDoc =
      await this.caseModel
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
      throw new NotFoundException(
        'Case not found',
      );
    }

    // A lawyer reads only the questionnaire of the partner they act for.
    const doc: any = caseDoc.toObject();
    const sides = await visiblePreQuestionnaireSides(
      { user: this.userModel, lawyer: this.lawyerModel },
      doc,
      actor ?? {},
    );
    return redactPreQuestionnaires(doc, sides, actor?.role);
  }

  // =====================================================
  // CASE STATUS
  // =====================================================

  async status(
    caseId: string,
  ) {
    const caseDoc =
      await this.caseModel
        .findById(caseId);

    if (!caseDoc) {
      throw new NotFoundException(
        'Case not found',
      );
    }

    return {
      workflowStatus:
        caseDoc.workflowStatus,

      fullyLocked:
        caseDoc.fullyLocked,

      priority:
        caseDoc.priority,
    };
  }

  // =====================================================
  // REVIEW COMPLETE
  // =====================================================

  /**
   * A lawyer finishes their review of their own partner's side. The review is
   * complete once both lawyers have finished (p1/p2LawyerApproved). Staff
   * (`sides` null) complete it for both, as this endpoint always did.
   */
  async reviewComplete(
    caseId: string,
    userId: string,
    sides?: ('P1' | 'P2')[] | null,
  ) {
    const caseDoc =
      await this.caseModel
        .findById(caseId);

    if (!caseDoc) {
      throw new NotFoundException(
        'Case not found',
      );
    }

    const now = new Date();
    const mine = sides && sides.length ? sides : ['P1', 'P2'];
    // The sides this call completes now, for the audit trail.
    const completed: ('P1' | 'P2')[] = [];
    if (mine.includes('P1') && !caseDoc.p1LawyerApproved) {
      caseDoc.p1LawyerApproved = true;
      caseDoc.p1LawyerApprovedAt = now;
      completed.push('P1');
    }
    if (mine.includes('P2') && !caseDoc.p2LawyerApproved) {
      caseDoc.p2LawyerApproved = true;
      caseDoc.p2LawyerApprovedAt = now;
      completed.push('P2');
    }

    if (caseDoc.p1LawyerApproved && caseDoc.p2LawyerApproved) {
      caseDoc.workflowStatus =
        CaseWorkflowStatus.LAWYER_REVIEW_COMPLETED;

      caseDoc.lawyerReviewCompleted =
        true;

      caseDoc.lawyerReviewCompletedAt =
        now;
    } else {
      // One lawyer has finished; the case is in review until the other does.
      caseDoc.workflowStatus =
        CaseWorkflowStatus.LAWYER_REVIEW;
    }

    await caseDoc.save();

    await this.createTimelineEntry(
      caseId,
      userId,
      'LAWYER_REVIEW_COMPLETED',
    );

    if (completed.length) {
      const [who, version] = await Promise.all([
        Promise.all(completed.map((s) => this.sideLabel(caseDoc, s))),
        this.currentAgreementVersion(caseDoc._id),
      ]);
      const both = caseDoc.p1LawyerApproved && caseDoc.p2LawyerApproved;
      await this.auditLawyerEvent(
        caseDoc,
        userId,
        AuditAction.LAWYER_REVIEW_COMPLETED,
        `Lawyer review completed for ${who.join(' and ')}` +
          (version ? ` on agreement ${version}` : '') +
          (both ? '. Both lawyers have now completed their review' : '. Waiting for the other lawyer'),
      );
    }

    return caseDoc;
  }

  // =====================================================
  // REQUEST ILA
  // =====================================================

  async requestILA(
    caseId: string,
    userId: string,
  ) {
    const caseDoc =
      await this.caseModel
        .findById(caseId);

    if (!caseDoc) {
      throw new NotFoundException(
        'Case not found',
      );
    }

    caseDoc.workflowStatus =
      CaseWorkflowStatus.LAWYER_ILA_PENDING;

    await caseDoc.save();

    await this.createTimelineEntry(
      caseId,
      userId,
      'ILA_REQUESTED',
    );

    await this.auditLawyerEvent(
      caseDoc,
      userId,
      AuditAction.ILA_REQUESTED,
      'Independent legal advice (ILA) requested from both partners',
      { stage: 'Independent legal advice' },
    );

    return caseDoc;
  }

  // =====================================================
  // P1 ILA
  // =====================================================

  async completeP1ILA(
    caseId: string,
    file: Express.Multer.File | undefined,
    userId: string,
  ) {
    const c =
      await this.caseModel
        .findById(caseId);

    if (!c) {
      throw new NotFoundException(
        'Case not found',
      );
    }

    // Stored before the step is completed: no file, no ILA.
    const evidence = await this.caseFiles.store(caseId, file, userId, {
      category: DocumentCategory.ILA_EVIDENCE,
      side: 'P1',
    });

    const wasConfirmed = Boolean(c.p1ILACompleted);
    c.p1ILACompleted =
      true;

    c.p1ILACompletedAt =
      new Date();

    c.p1ILAFile =
      String(evidence._id);

    await c.save();

    await this.createTimelineEntry(
      caseId,
      userId,
      'P1_ILA_COMPLETED',
    );

    await this.auditLawyerEvent(
      c,
      userId,
      AuditAction.ILA_COMPLETED,
      `Independent legal advice confirmed for ${await this.sideLabel(c, 'P1')}. ` +
        `Evidence: ${evidence.originalName}`,
      {
        stage: 'Independent legal advice',
        changedFields: {
          'Partner 1 ILA': { old: wasConfirmed ? 'Confirmed' : 'Not confirmed', new: 'Confirmed' },
        },
      },
    );

    return c;
  }

  // =====================================================
  // P2 ILA
  // =====================================================

  async completeP2ILA(
    caseId: string,
    file: Express.Multer.File | undefined,
    userId: string,
  ) {
    const c =
      await this.caseModel
        .findById(caseId);

    if (!c) {
      throw new NotFoundException(
        'Case not found',
      );
    }

    // Stored before the step is completed: no file, no ILA.
    const evidence = await this.caseFiles.store(caseId, file, userId, {
      category: DocumentCategory.ILA_EVIDENCE,
      side: 'P2',
    });

    const wasConfirmed = Boolean(c.p2ILACompleted);
    c.p2ILACompleted =
      true;

    c.p2ILACompletedAt =
      new Date();

    c.p2ILAFile =
      String(evidence._id);

    await c.save();

    await this.createTimelineEntry(
      caseId,
      userId,
      'P2_ILA_COMPLETED',
    );

    await this.auditLawyerEvent(
      c,
      userId,
      AuditAction.ILA_COMPLETED,
      `Independent legal advice confirmed for ${await this.sideLabel(c, 'P2')}. ` +
        `Evidence: ${evidence.originalName}`,
      {
        stage: 'Independent legal advice',
        changedFields: {
          'Partner 2 ILA': { old: wasConfirmed ? 'Confirmed' : 'Not confirmed', new: 'Confirmed' },
        },
      },
    );

    return c;
  }

  // =====================================================
  // ILA STATUS
  // =====================================================

  async ilaStatus(
    caseId: string,
  ) {
    const c =
      await this.caseModel
        .findById(caseId);

    if (!c) {
      throw new NotFoundException(
        'Case not found',
      );
    }

    return {
      p1ILACompleted:
        c.p1ILACompleted,

      p2ILACompleted:
        c.p2ILACompleted,

      p1ILACompletedAt:
        c.p1ILACompletedAt,

      p2ILACompletedAt:
        c.p2ILACompletedAt,
    };
  }

  // =====================================================
  // P1 LAWYER SIGNOFF
  // =====================================================

  async p1Signoff(
    caseId: string,
    userId: string,
  ) {
    const c =
      await this.caseModel
        .findById(caseId);

    if (!c) {
      throw new NotFoundException(
        'Case not found',
      );
    }

    const wasDual = Boolean(c.dualLawyerSignoffCompleted);
    c.p1LawyerSigned =
      true;

    c.p1LawyerSignedAt =
      new Date();

    // Whichever lawyer signs last completes the sign-off (p2Signoff does the
    // same); before, only a P2 sign-off could move the case on.
    if (
      c.p1LawyerSigned &&
      c.p2LawyerSigned
    ) {
      c.dualLawyerSignoffCompleted = true;
      c.dualLawyerSignoffCompletedAt = new Date();
      c.workflowStatus =
        CaseWorkflowStatus.LAWYER_CLIENT_CONFIRMATION;
    }

    await c.save();

    await this.createTimelineEntry(
      caseId,
      userId,
      'P1_LAWYER_SIGNOFF',
    );

    {
      const [who, version] = await Promise.all([
        this.sideLabel(c, 'P1'),
        this.currentAgreementVersion(c._id),
      ]);
      await this.auditLawyerEvent(
        c,
        userId,
        AuditAction.LAWYER_SIGNED_OFF,
        `Final approval given by the lawyer for ${who} on agreement ${version ?? '(no version on file)'}` +
          (c.dualLawyerSignoffCompleted && !wasDual ? '. Both lawyers have now signed off' : ''),
        {
          stage: 'Lawyer sign-off',
          changedFields: {
            'Partner 1 lawyer sign-off': { old: 'Not signed', new: `Signed (${version ?? 'version unknown'})` },
          },
        },
      );
    }

    return c;
  }

  // =====================================================
  // P2 LAWYER SIGNOFF
  // =====================================================

  async p2Signoff(
    caseId: string,
    userId: string,
  ) {
    const c =
      await this.caseModel
        .findById(caseId);

    if (!c) {
      throw new NotFoundException(
        'Case not found',
      );
    }

    const wasDual = Boolean(c.dualLawyerSignoffCompleted);
    c.p2LawyerSigned =
      true;

    c.p2LawyerSignedAt =
      new Date();

    if (
      c.p1LawyerSigned &&
      c.p2LawyerSigned
    ) {
      c.dualLawyerSignoffCompleted =
        true;

      c.dualLawyerSignoffCompletedAt =
        new Date();

      c.workflowStatus =
        CaseWorkflowStatus.LAWYER_CLIENT_CONFIRMATION;
    }

    await c.save();

    await this.createTimelineEntry(
      caseId,
      userId,
      'DUAL_LAWYER_SIGNOFF_COMPLETE',
    );

    {
      const [who, version] = await Promise.all([
        this.sideLabel(c, 'P2'),
        this.currentAgreementVersion(c._id),
      ]);
      await this.auditLawyerEvent(
        c,
        userId,
        AuditAction.LAWYER_SIGNED_OFF,
        `Final approval given by the lawyer for ${who} on agreement ${version ?? '(no version on file)'}` +
          (c.dualLawyerSignoffCompleted && !wasDual ? '. Both lawyers have now signed off' : ''),
        {
          stage: 'Lawyer sign-off',
          changedFields: {
            'Partner 2 lawyer sign-off': { old: 'Not signed', new: `Signed (${version ?? 'version unknown'})` },
          },
        },
      );
    }

    return c;
  }

  // =====================================================
  // P1 FINAL CONFIRMATION
  // =====================================================

  async finalP1Confirmation(
    caseId: string,
    file: Express.Multer.File | undefined,
    userId: string,
  ) {
    const c =
      await this.caseModel
        .findById(caseId);

    if (!c) {
      throw new NotFoundException(
        'Case not found',
      );
    }

    const evidence = await this.caseFiles.store(caseId, file, userId, {
      category: DocumentCategory.FINAL_CONFIRMATION,
      side: 'P1',
    });

    const wasConfirmed = Boolean(c.finalP1Confirmed);
    c.finalP1Confirmed =
      true;

    c.finalP1ConfirmedAt =
      new Date();

    await c.save();

    await this.auditLawyerEvent(
      c,
      userId,
      AuditAction.FINAL_CONFIRMATION,
      `Final acknowledgement recorded for ${await this.sideLabel(c, 'P1')}. ` +
        `Evidence: ${evidence.originalName}`,
      {
        stage: 'Final client confirmation',
        changedFields: {
          'Partner 1 final acknowledgement': { old: wasConfirmed ? 'Confirmed' : 'Not confirmed', new: 'Confirmed' },
        },
      },
    );

    return c;
  }

  // =====================================================
  // P2 FINAL CONFIRMATION
  // =====================================================

  async finalP2Confirmation(
    caseId: string,
    file: Express.Multer.File | undefined,
    userId: string,
  ) {
    const c =
      await this.caseModel
        .findById(caseId);

    if (!c) {
      throw new NotFoundException(
        'Case not found',
      );
    }

    const evidence = await this.caseFiles.store(caseId, file, userId, {
      category: DocumentCategory.FINAL_CONFIRMATION,
      side: 'P2',
    });

    const wasConfirmed = Boolean(c.finalP2Confirmed);
    c.finalP2Confirmed =
      true;

    c.finalP2ConfirmedAt =
      new Date();

    await c.save();

    await this.auditLawyerEvent(
      c,
      userId,
      AuditAction.FINAL_CONFIRMATION,
      `Final acknowledgement recorded for ${await this.sideLabel(c, 'P2')}. ` +
        `Evidence: ${evidence.originalName}`,
      {
        stage: 'Final client confirmation',
        changedFields: {
          'Partner 2 final acknowledgement': { old: wasConfirmed ? 'Confirmed' : 'Not confirmed', new: 'Confirmed' },
        },
      },
    );

    return c;
  }

  // =====================================================
  // CONFIRMATIONS
  // =====================================================

  async confirmations(
    caseId: string,
  ) {
    const c =
      await this.caseModel
        .findById(caseId);

    if (!c) {
      throw new NotFoundException(
        'Case not found',
      );
    }

    return {
      finalP1Confirmed:
        c.finalP1Confirmed,

      finalP2Confirmed:
        c.finalP2Confirmed,

      finalP1ConfirmedAt:
        c.finalP1ConfirmedAt,

      finalP2ConfirmedAt:
        c.finalP2ConfirmedAt,
    };
  }

  // =====================================================
  // COMPLETE CASE
  // =====================================================

  async completeCase(
    caseId: string,
    userId: string,
  ) {
    const c =
      await this.caseModel
        .findById(caseId);

    if (!c) {
      throw new NotFoundException(
        'Case not found',
      );
    }

    if (
      !c.finalP1Confirmed ||
      !c.finalP2Confirmed
    ) {
      throw new BadRequestException(
        'Client confirmations missing',
      );
    }

    c.workflowStatus =
      CaseWorkflowStatus.COMPLETED;

    c.completedAt =
      new Date();

    c.readyForArchive =
      true;

    await c.save();

    await this.createTimelineEntry(
      caseId,
      userId,
      'CASE_COMPLETED',
    );

    await this.createAuditLog(
      caseId,
      userId,
      'CASE_COMPLETED',
    );

    const finalVersion = await this.currentAgreementVersion(c._id);
    await this.auditLawyerEvent(
      c,
      userId,
      AuditAction.CASE_COMPLETED,
      `Case completed and closed${finalVersion ? ` on agreement ${finalVersion}` : ''}; ready for archive`,
      { stage: 'Completed' },
    );

    return c;
  }

  // =====================================================
  // DOCUMENTS
  // =====================================================

  async uploadDocument(
    caseId: string,
    file: Express.Multer.File | undefined,
    userId: string,
    side: LawyerSide | null,
  ) {
    const document = await this.caseFiles.store(caseId, file, userId, {
      category: DocumentCategory.LEGAL_DOCUMENT,
      side,
    });

    await this.createTimelineEntry(
      caseId,
      userId,
      'DOCUMENT_UPLOADED',
    );

    await this.auditLawyerEvent(
      { _id: new Types.ObjectId(caseId) },
      userId,
      AuditAction.DOCUMENT_UPLOADED,
      `Supporting document uploaded: ${document.originalName} ` +
        `(${document.mimeType}, attachment ${String(document._id)})`,
      { stage: 'Documents', entityType: 'CaseDocument', entityId: document._id },
    );

    return document;
  }

  documents(caseId: string, actor: any) {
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
    const userId: string = actor.id;
    const removed = await this.caseFiles.remove(caseId, documentId, actor);

    await this.createAuditLog(
      caseId,
      userId,
      'DOCUMENT_DELETED',
    );

    if (removed) {
      await this.auditLawyerEvent(
        { _id: new Types.ObjectId(caseId) },
        userId,
        AuditAction.DELETED,
        `Supporting document removed: ${removed.originalName || removed.fileName || 'document'} (attachment ${documentId})`,
        {
          stage: 'Documents',
          entityType: 'CaseDocument',
          entityId: removed._id,
          changedFields: { 'Supporting document': { old: removed.originalName || removed.fileName || documentId, new: 'Removed' } },
        },
      );
    }

    return {
      success: true,
    };
  }

  // =====================================================
  // NOTES
  // =====================================================

  async addNote(
    caseId: string,
    dto: CreateNoteDto,
    userId: string,
  ) {
    const note =
      await this.noteModel.create({
        caseId:
          new Types.ObjectId(
            caseId,
          ),

        category:
          dto.category,

        note:
          dto.note,

        createdBy:
          new Types.ObjectId(
            userId,
          ),
      });

    await this.createTimelineEntry(
      caseId,
      userId,
      'NOTE_ADDED',
    );

    await this.auditLawyerEvent(
      { _id: new Types.ObjectId(caseId) },
      userId,
      AuditAction.NOTE_CREATED,
      `Lawyer note added${dto.category ? ` (${dto.category})` : ''}`,
      { stage: 'Notes', entityType: 'LawyerNote', entityId: note._id },
    );

    return note;
  }

  async notes(
    caseId: string,
  ) {
    return this.noteModel
      .find({
        caseId:
          new Types.ObjectId(
            caseId,
          ),

        isActive:
          true,
      })
      .populate(
        'createdBy',
      )
      .sort({
        createdAt: -1,
      });
  }

  async deleteNote(
    caseId: string,
    noteId: string,
    userId: string,
  ) {
    await this.noteModel
      .findByIdAndUpdate(
        noteId,
        {
          isActive:
            false,
        },
      );

    await this.createAuditLog(
      caseId,
      userId,
      'NOTE_DELETED',
    );

    await this.auditLawyerEvent(
      { _id: new Types.ObjectId(caseId) },
      userId,
      AuditAction.DELETED,
      'Lawyer note deleted',
      { stage: 'Notes', entityType: 'LawyerNote', entityId: noteId },
    );

    return {
      success: true,
    };
  }

  // =====================================================
  // CASE VERSIONING
  // =====================================================

  async createVersion(
    caseId: string,
    dto: CreateVersionDto,
    userId: string,
  ) {
    const caseDoc =
      await this.caseModel
        .findById(caseId);

    if (!caseDoc) {
      throw new NotFoundException(
        'Case not found',
      );
    }

    const versionNo =
      (caseDoc.totalVersions || 0) +
      1;

    const version =
      await this.versionModel.create({
        caseId:
          new Types.ObjectId(
            caseId,
          ),

        versionNumber:
          `V${versionNo}`,

        versionType:
          'CASE',

        snapshot:
          dto.updatedVersion,

        changeReason:
          dto.changeReason,

        createdBy:
          new Types.ObjectId(
            userId,
          ),
      });

    const changes =
      this.generateChangeSet(
        dto.previousVersion,
        dto.updatedVersion,
      );

    for (
      const change of changes
    ) {
      await this.changeSetModel
        .create({
          caseId:
            new Types.ObjectId(
              caseId,
            ),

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

  async versions(
    caseId: string,
  ) {
    return this.versionModel
      .find({
        caseId:
          new Types.ObjectId(
            caseId,
          ),
      })
      .populate(
        'createdBy',
      )
      .sort({
        createdAt: -1,
      });
  }

  async version(
    versionId: string,
  ) {
    return this.versionModel
      .findById(
        versionId,
      );
  }

  async compareVersions(
    caseId: string,
    from: string,
    to: string,
  ) {
    return this.changeSetModel
      .find({
        caseId:
          new Types.ObjectId(
            caseId,
          ),

        fromVersion:
          from,

        toVersion:
          to,
      });
  }

  async changeSets(
    caseId: string,
  ) {
    return this.changeSetModel
      .find({
        caseId:
          new Types.ObjectId(
            caseId,
          ),
      });
  }

  // =====================================================
  // AGREEMENTS
  // =====================================================

  async agreements(
    caseId: string,
  ) {
    return this.agreementVersionModel
      .find({
        caseId:
          new Types.ObjectId(
            caseId,
          ),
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
    if (!file) {
      throw new BadRequestException(
        'File is required',
      );
    }

    const count =
      await this.agreementVersionModel
        .countDocuments({
          caseId:
            new Types.ObjectId(
              caseId,
            ),
        });

    return this.agreementVersionModel
      .create({
        caseId:
          new Types.ObjectId(
            caseId,
          ),

        version:
          `V${count + 1}`,

        fileUrl:
          file.path ??
          file.filename,

        uploadedBy:
          new Types.ObjectId(
            userId,
          ),
      });
  }

  async compareAgreements(
    caseId: string,
    left: string,
    right: string,
  ) {
    const first =
      await this.agreementVersionModel
        .findOne({
          caseId:
            new Types.ObjectId(
              caseId,
            ),

          version:
            left,
        });

    const second =
      await this.agreementVersionModel
        .findOne({
          caseId:
            new Types.ObjectId(
              caseId,
            ),

          version:
            right,
        });

    return {
      left: first,
      right: second,
    };
  }

  // =====================================================
  // TIMELINE
  // =====================================================

  async timeline(
    caseId: string,
  ) {
    return this.timelineModel
      .find({
        caseId:
          new Types.ObjectId(
            caseId,
          ),
      })
      .populate(
        'performedBy',
      )
      .sort({
        createdAt: -1,
      });
  }

  // =====================================================
  // AUDIT LOG
  // =====================================================

  // The case's audit trail, from the audit-log module (see
  // CaseManagerService.auditLog).
  async auditLog(
    caseId: string,
    options?: { limit?: number; skip?: number },
  ) {
    return this.auditLogService.getCaseTimeline(caseId, options);
  }

  // =====================================================
  // COMPLETED CASES
  // =====================================================

  // =====================================================
  // MY CASES (every case assigned to the caller)
  // =====================================================

  /**
   * Every case this lawyer is assigned to.
   *
   * `scope` narrows the list; the default is "all" because the portal's
   * dashboard derives its own stage counts (total / onboarding / onboarded /
   * completed) from this one response.
   *
   *   all       - every assigned case (default)
   *   active    - still in flight: not completed, cancelled or archived
   *   completed - COMPLETED only
   *
   * `status` filters to one or more exact workflow statuses instead.
   */
  async myCases(
    userId: string,
    options: {
      scope?: string;
      status?: string | string[];
    } = {},
  ) {

    const assigned =
      await this.assignedCaseFilter(
        userId,
      );

      console.log("assigned", assigned)

    const criteria: Record<string, any>[] = [assigned];

    const statuses =
      this.parseStatuses(
        options.status,
      );

      console.log("statuses", statuses)

    if (statuses.length) {
      criteria.push({
        workflowStatus: {
          $in: statuses,
        },
      });
    } else {
      const scope = (
        options.scope ?? 'all'
      )
        .toString()
        .trim()
        .toLowerCase();

      if (scope === 'active') {
        criteria.push({
          workflowStatus: {
            $nin: [
              CaseWorkflowStatus.COMPLETED,
              CaseWorkflowStatus.CANCELLED,
              CaseWorkflowStatus.ARCHIVED,
            ],
          },
        });
      } else if (
        scope === 'completed'
      ) {
        criteria.push({
          workflowStatus:
            CaseWorkflowStatus.COMPLETED,
        });
      }
    }

    console.log("criteria", criteria)

     const findcases = await  this.caseModel
      .find({ $and: criteria })
      .populate('owner')
      .populate('invitedUser')
      .populate('assignedCaseManager')
      .sort({ updatedAt: -1, createdAt: -1 });

      console.log("findcases",findcases)

      return findcases;
  }

  private parseStatuses(
    status?: string | string[],
  ): string[] {
    if (!status) {
      return [];
    }

    const known = new Set<string>(
      Object.values(
        CaseWorkflowStatus,
      ),
    );

    const requested = (
      Array.isArray(status)
        ? status
        : [status]
    )
      .flatMap((s) =>
        String(s).split(','),
      )
      .map((s) =>
        s.trim().toUpperCase(),
      )
      .filter(Boolean);

    const unknown = requested.filter(
      (s) => !known.has(s),
    );

    if (unknown.length) {
      throw new BadRequestException(
        `Unknown case status: ${unknown.join(', ')}`,
      );
    }

    return [...new Set(requested)];
  }

  // =====================================================
  async completedCases(
    userId: string,
  ) {
    const assigned =
      await this.assignedCaseFilter(
        userId,
      );

    return this.caseModel
      .find({
        $and: [
          assigned,

          {
            workflowStatus: {
              $in: [
                CaseWorkflowStatus.COMPLETED,
                CaseWorkflowStatus.ARCHIVED,
              ],
            },
          },
        ],
      })
      .populate('owner')
      .populate('invitedUser')
      .populate(
        'assignedLawyerP1',
      )
      .populate(
        'assignedLawyerP2',
      )
      .sort({
        completedAt: -1,
        updatedAt: -1,
      });
  }

  /**
   * The lawyer's own assignments, one row per case with the side they act
   * for and that side's stage. `active`: every assigned case not archived
   * (dashboard + Active Cases). `archived` (Archived Cases): every archived
   * case on the platform, whether or not this lawyer acted on it, plus the
   * lawyer's own completed cases ("Recently Completed" until archived).
   * Rows for cases the lawyer did not act on have `assignedToMe: false`.
   */
  async assignments(
    userId: string,
    scope: 'active' | 'archived' = 'active',
  ) {
    const ids = await this.resolveLawyerIds(userId);
    const mine = new Set(ids.map(String));
    // The solicitor each partner chose, or (older cases) the one a case
    // manager assigned; sideFor() below settles which applies.
    const assignedToMe = {
      $or: [
        ...assignedLawyerFilter(ids).$or,
        { assignedLawyerP1: { $in: ids } },
        { assignedLawyerP2: { $in: ids } },
      ],
    };

    const filter =
      scope === 'archived'
        ? {
            $or: [
              { workflowStatus: CaseWorkflowStatus.ARCHIVED },
              { $and: [assignedToMe, { workflowStatus: CaseWorkflowStatus.COMPLETED }] },
            ],
          }
        : {
            $and: [
              assignedToMe,
              { workflowStatus: { $nin: [CaseWorkflowStatus.CANCELLED, CaseWorkflowStatus.ARCHIVED] } },
            ],
          };

    const cases = await this.caseModel
      .find(filter)
      .populate('owner', 'firstName middleName lastName email')
      .populate('invitedUser', 'firstName middleName lastName email')
      .sort({ updatedAt: -1, createdAt: -1 })
      .lean()
      .exec();

    return cases
      .map((c: any) => {
        const side = sideFor(c, mine);
        if (side) return { ...toAssignmentRow(c, side), assignedToMe: true };
        // An archived case this lawyer did not act on: shown from Partner 1's
        // side, with no side of its own.
        if (scope === 'archived' && c.workflowStatus === CaseWorkflowStatus.ARCHIVED) {
          return {
            ...toAssignmentRow(c, 'P1'),
            side: null,
            dateAssigned: null,
            assignedToMe: false,
          };
        }
        return null;
      })
      .filter(Boolean);
  }

  // =====================================================
  // CONFIRMATION HELPERS
  // =====================================================

  async uploadP1Confirmation(
    caseId: string,
    file: any,
    userId: string,
  ) {
    const c =
      await this.caseModel
        .findById(caseId);

    if (!c) {
      throw new NotFoundException(
        'Case not found',
      );
    }

    c.p1Confirmed =
      true;

    c.p1ConfirmedAt =
      new Date();

    await c.save();

    return c;
  }

  async uploadP2Confirmation(
    caseId: string,
    file: any,
    userId: string,
  ) {
    const c =
      await this.caseModel
        .findById(caseId);

    if (!c) {
      throw new NotFoundException(
        'Case not found',
      );
    }

    c.p2Confirmed =
      true;

    c.p2ConfirmedAt =
      new Date();

    // Records the confirmation only. It used to move the case to
    // LAWYER_REVIEW_COMPLETED, which would skip the lawyers' own review.
    await c.save();

    return c;
  }

  async getConfirmations(
    caseId: string,
  ) {
    const caseDoc =
      await this.caseModel
        .findById(caseId);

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

  // =====================================================
  // TIMELINE HELPER
  // =====================================================

  private async createTimelineEntry(
    caseId: string,
    userId: string,
    action: string,
    notes?: string,
  ) {
    return this.timelineModel
      .create({
        caseId:
          new Types.ObjectId(
            caseId,
          ),

        performedBy:
          new Types.ObjectId(
            userId,
          ),

        action,

        notes,
      });
  }

  // =====================================================
  // AUDIT HELPER
  // =====================================================

  private async createAuditLog(
    caseId: string,
    userId: string,
    action: string,
    notes?: string,
  ) {
    return this.auditLogModel
      .create({
        caseId:
          new Types.ObjectId(
            caseId,
          ),

        userId:
          new Types.ObjectId(
            userId,
          ),

        action,

        notes,
      });
  }
}