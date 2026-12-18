import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { AuditLogService } from './audit-log.service';
import { AuditAction, AuditModule } from './enum/audit-action.enum';
import { RequestContext } from '../request-context';
import { JwtAuthGuard } from '../jwt-auth.guard';
import { Roles } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { MAX_PAGE_SIZE } from '../paging';

// Case timelines and user activity are staff-only; these routes used to answer
// to anyone, signed in or not.
@Controller('audit-logs')
@Roles('superadmin', 'admin', 'case_manager')
@UseGuards(JwtAuthGuard, RolesGuard)
export class AuditLogController {
  constructor(private readonly auditLogService: AuditLogService) {}

  @Get('case/:caseId')
  async getCaseTimeline(
    @Param('caseId') caseId: string,
    @Query('limit') limit?: string,
    @Query('skip') skip?: string,
  ) {
    // Looking at a case's audit trail is itself recorded, so who viewed it is traceable.
    await this.auditLogService.log({
      module: AuditModule.CASE,
      entityType: 'Case',
      entityId: caseId,
      caseId,
      action: AuditAction.AUDIT_LOG_ACCESSED,
      userId: RequestContext.get()?.user?.id ?? null,
      notes: 'Case audit trail viewed',
    });

    // At most one page of MAX_PAGE_SIZE: a limit of 0 would mean "no limit"
    // to MongoDB, and a negative skip is an error there.
    const n = Math.floor(Number(limit));
    const from = Math.floor(Number(skip));
    return this.auditLogService.getCaseTimeline(caseId, {
      limit: n >= 1 ? Math.min(n, MAX_PAGE_SIZE) : undefined,
      skip: from >= 1 ? from : undefined,
    });
  }

  @Get('user/:userId')
  async getUserActivity(
    @Param('userId') userId: string,
    @Query('module') module?: string,
  ) {
    return this.auditLogService.getUserActivity(userId, { module });
  }

  @Get('entity/:entityType/:entityId')
  async getEntityHistory(
    @Param('entityType') entityType: string,
    @Param('entityId') entityId: string,
  ) {
    return this.auditLogService.getEntityHistory(entityType, entityId);
  }
}