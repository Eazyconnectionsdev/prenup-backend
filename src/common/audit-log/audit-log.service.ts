import {
  Injectable,
  Logger,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AuditLog, AuditLogDocument } from './schemas/audit-log.schema';
import { CreateAuditLogDto } from './dto/create-audit-log.dto';
import { RequestContext } from '../request-context';

const toObjectId = (v: unknown): Types.ObjectId | null =>
  v && Types.ObjectId.isValid(String(v)) ? new Types.ObjectId(String(v)) : null;


@Injectable()
export class AuditLogService {
  private readonly logger = new Logger(AuditLogService.name);

  constructor(
    @InjectModel(AuditLog.name)
    private readonly auditLogModel: Model<AuditLogDocument>,
  ) {}

  async log(dto: CreateAuditLogDto): Promise<AuditLogDocument | null> {
    try {
      // Who, and from where, default to the request being served, so every
      // entry can show them in its details.
      const ctx = RequestContext.get();
      const entry = new this.auditLogModel({
        module: dto.module,
        entityType: dto.entityType,
        entityId: new Types.ObjectId(dto.entityId),
        caseId: new Types.ObjectId(dto.caseId),
        action: dto.action,
        // No actor means System -- never a made-up id.
        userId: toObjectId(dto.userId),
        userRole: dto.userRole ?? ctx?.user?.role,
        stage: dto.stage,
        changedFields: dto.changedFields,
        notes: dto.notes,

        ipAddress: dto.ipAddress ?? ctx?.ip,
        userAgent: dto.userAgent ?? ctx?.userAgent,
      });

      return await entry.save();
    } catch (err) {
      this.logger.error(
        `Audit log failed [module=${dto.module}, entity=${dto.entityType}:${dto.entityId}, action=${dto.action}]`,
        err instanceof Error ? err.stack : String(err),

      );
      return null;
    }

  }


  async getCaseTimeline(

    caseId: string | Types.ObjectId,

    options?: { limit?: number; skip?: number },

  ): Promise<AuditLogDocument[]> {
    return this.auditLogModel


      .find({ caseId: new Types.ObjectId(caseId) })

      .sort({ createdAt: -1 })
      .skip(options?.skip ?? 0)
      .limit(options?.limit ?? 100)
      .populate('userId', 'firstName lastName email role')
  }



  async getEntityHistory(
    entityType: string,
    entityId: string | Types.ObjectId,
  ): Promise<AuditLogDocument[]> {
    return this.auditLogModel
      .find({ entityType, entityId: new Types.ObjectId(entityId) })

      .sort({ createdAt: -1 })
      .populate('userId', 'firstName lastName email role')

  }

  async getUserActivity(

    userId: string | Types.ObjectId,

    options?: { module?: string; limit?: number },
  ): Promise<AuditLogDocument[]> {
    return this.auditLogModel
      .find({

        userId: new Types.ObjectId(userId),

        ...(options?.module ? { module: options.module } : {}),
      })

      .sort({ createdAt: -1 })
      .limit(options?.limit ?? 100)

  }


  async getModuleLogs(
    module: string,
    options?: { limit?: number; skip?: number },

  ): Promise<AuditLogDocument[]> {
    return this.auditLogModel
      .find({ module })
      .sort({ createdAt: -1 })
      .skip(options?.skip ?? 0)
      .limit(options?.limit ?? 100)
  }
}