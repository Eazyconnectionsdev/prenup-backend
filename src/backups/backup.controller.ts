import { Body, Controller, Get, HttpCode, Param, Post, Put, Req, StreamableFile, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../common/jwt-auth.guard';
import { Roles } from '../common/roles.decorator';
import { RolesGuard } from '../common/roles.guard';
import { BackupDownloadDto } from './backup-download.dto';
import { BackupDownloadService } from './backup-download.service';
import { BackupSettingsDto } from './backup-settings.dto';
import { BackupService } from './backup.service';

/**
 * Admin -> Backups. Admins and super admins only. A backup holds every
 * client's data, so downloading one also needs the admin's password.
 */
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('superadmin', 'admin')
@Controller('admin/backups')
export class BackupController {
  constructor(
    private readonly backups: BackupService,
    private readonly downloads: BackupDownloadService,
  ) {}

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

  // POST, so the password is not in the address.
  @Post(':name/download')
  @HttpCode(200)
  async download(@Param('name') name: string, @Body() dto: BackupDownloadDto, @Req() req: any) {
    const { stream, length } = await this.downloads.open(name, req.user, dto.password);
    req.res.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(stream, {
      type: 'application/zip',
      length,
      disposition: `attachment; filename="${name}.zip"`,
    });
  }
}
