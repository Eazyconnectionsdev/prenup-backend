import { BadRequestException, Body, Controller, ForbiddenException, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { IsArray, IsBoolean, IsOptional, IsString } from 'class-validator';
import { JwtAuthGuard } from '../common/jwt-auth.guard';
import { AdminDataService, DATA_KINDS, DataKind } from './admin-data.service';

class DataSelectionDto {
  @IsArray()
  @IsString({ each: true })
  ids!: string[];

  // Cases tab: also delete the clients on the cases (those on no other case).
  @IsOptional()
  @IsBoolean()
  deleteAccounts?: boolean;
}

class DataDeleteDto extends DataSelectionDto {
  // Must be the word DELETE, typed by the admin.
  @IsString()
  confirm!: string;

  @IsOptional()
  @IsBoolean()
  resetCaseNumbers?: boolean;
}

/**
 * Admin -> Data Management: permanently delete cases, clients, case managers
 * and lawyers (for clearing test data). Admins and superadmins only.
 */
@UseGuards(JwtAuthGuard)
@Controller('admin/data')
export class AdminDataController {
  constructor(private readonly data: AdminDataService) {}

  private admin(req: any) {
    const user = req.user;
    if (!user || !['admin', 'superadmin'].includes(user.role)) {
      throw new ForbiddenException('Admins only');
    }
    return user;
  }

  private kind(kind: string): DataKind {
    if (!DATA_KINDS.includes(kind as DataKind)) throw new BadRequestException('Unknown data type');
    return kind as DataKind;
  }

  @Get('summary')
  summary(@Req() req) {
    this.admin(req);
    return this.data.summary();
  }

  @Get(':kind')
  list(@Req() req, @Param('kind') kind: string, @Query('search') search?: string) {
    this.admin(req);
    return this.data.list(this.kind(kind), search ?? '');
  }

  @Post(':kind/preview')
  preview(@Req() req, @Param('kind') kind: string, @Body() body: DataSelectionDto) {
    this.admin(req);
    return this.data.preview(this.kind(kind), body.ids, { deleteAccounts: body.deleteAccounts });
  }

  @Post(':kind/delete')
  remove(@Req() req, @Param('kind') kind: string, @Body() body: DataDeleteDto) {
    const user = this.admin(req);
    return this.data.delete(this.kind(kind), body.ids, body.confirm, user, {
      resetCaseNumbers: body.resetCaseNumbers,
      deleteAccounts: body.deleteAccounts,
    });
  }
}
