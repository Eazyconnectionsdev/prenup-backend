import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../common/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../common/optional-jwt-auth.guard';
import { Roles } from '../common/roles.decorator';
import { RolesGuard } from '../common/roles.guard';
import { ClientErrorReportDto, UpdateErrorStatusDto } from './dto/error-log.dto';
import { ErrorLogService } from './error-log.service';

/**
 * POST /app-issues: error reports from the browser and the Next.js server.
 * Open to signed-out visitors (errors happen on the login page too); the
 * caller is attached when they are signed in. Rate limited per address in
 * the service. The neutral name keeps it clear of ad-blocker lists that
 * match "error" or "log" in report URLs.
 */
@Controller('app-issues')
export class ClientErrorController {
  constructor(private readonly errors: ErrorLogService) {}

  @Post()
  @HttpCode(202)
  @UseGuards(OptionalJwtAuthGuard)
  report(@Body() dto: ClientErrorReportDto, @Req() req: any) {
    return this.errors.captureClientReport(dto, req);
  }
}

/** Admin -> Internal Errors. Admins and super admins only. */
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('superadmin', 'admin')
@Controller('admin/internal-errors')
export class AdminErrorLogController {
  constructor(private readonly errors: ErrorLogService) {}

  // ?status=OPEN|RESOLVED|IGNORED &source=FRONTEND|BACKEND &kind= &range= &from= &to= &search= &page= &pageSize=
  @Get()
  list(@Query() q: Record<string, any>) {
    return this.errors.list(q);
  }

  @Get('summary')
  summary() {
    return this.errors.summary();
  }

  @Get(':id')
  one(@Param('id') id: string) {
    return this.errors.findOne(id);
  }

  // Resolve, ignore or reopen one or more errors.
  @Patch()
  setStatus(@Body() dto: UpdateErrorStatusDto, @Req() req: any) {
    return this.errors.setStatus(dto.ids, dto.status, req.user);
  }
}
