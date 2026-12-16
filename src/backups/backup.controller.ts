import { Body, Controller, Get, HttpCode, Post, Put, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../common/jwt-auth.guard';
import { Roles } from '../common/roles.decorator';
import { RolesGuard } from '../common/roles.guard';
import { BackupSettingsDto } from './backup-settings.dto';
import { BackupService } from './backup.service';

/**
 * Admin -> Backups. Admins and super admins only. A backup holds every
 * client's data, so the files stay on the server: there is no download here.
 */
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('superadmin', 'admin')
@Controller('admin/backups')
export class BackupController {
  constructor(private readonly backups: BackupService) {}

  @Get()
  overview() {
    return this.backups.overview();
  }

  @Put('settings')
  saveSettings(@Body() dto: BackupSettingsDto) {
    return this.backups.saveSettings(dto);
  }

  @Post()
  @HttpCode(202)
  async start(@Req() req: any) {
    const { running } = await this.backups.start('manual', req.user?.name || req.user?.email || null);
    return { running };
  }
}
