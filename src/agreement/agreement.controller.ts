import {
  Controller,
  Post,
  Get,
  Param,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
  UseGuards,
  BadRequestException,
  Body,
  Query,
  StreamableFile,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { AgreementService } from './agreement.service';

import { JwtAuthGuard } from '../common/jwt-auth.guard';
import { CompareVersionsDto } from './dto/compare-versions.dto';
import { CHECKIN_UPLOAD } from '../common/upload-rules';

@Controller('agreement/:caseId/document')
export class AgreementController {
  constructor(private readonly agreementService: AgreementService) {}

  @UseGuards(JwtAuthGuard)
  @Post('generate')
  async generate(@Param('caseId') caseId: string, @Req() req) {
    return this.agreementService.generateAgreementDocument(caseId, req.user.id);
  }

  @UseGuards(JwtAuthGuard)
  @Post('cm/generate')
  async cmGenerate(@Param('caseId') caseId: string, @Req() req) {
    return this.agreementService.cmGenerateDocument(caseId, req.user.id);
  }

  @UseGuards(JwtAuthGuard)
  @Post('lawyer/initialize')
  async initializeLawyerStage(@Param('caseId') caseId: string, @Req() req) {
    return this.agreementService.initializeLawyerStage(caseId, req.user.id);
  }

  @UseGuards(JwtAuthGuard)
  @Post('lawyer/checkout')
  async checkOut(@Param('caseId') caseId: string, @Req() req) {
    return this.agreementService.lawyerCheckOut(
      caseId,
      req.user.id,
      req.user.role,
    );
  }

  @UseGuards(JwtAuthGuard)
  @Post('lawyer/checkin')
  @UseInterceptors(FileInterceptor('file', CHECKIN_UPLOAD))
  async checkIn(
    @Param('caseId') caseId: string,
    @UploadedFile() file: Express.Multer.File,
    @Body('amendmentSummary') amendmentSummaryRaw: string,
    @Req() req,
  ) {
    // Without a file there is nothing to check in (this used to fail with 500).
    if (!file?.buffer?.length) {
      throw new BadRequestException('Choose the agreement file (.docx) to check in.');
    }

    return this.agreementService.lawyerCheckIn(
      caseId,
      req.user.id,
      req.user.role,
      file.buffer,
      amendmentSummaryRaw,
    );
  }

  @UseGuards(JwtAuthGuard)
  @Post('lawyer/release')
  async release(@Param('caseId') caseId: string, @Req() req) {
    return this.agreementService.lawyerManualRelease(
      caseId,
      req.user.id,
      req.user.role,
    );
  }
  @UseGuards(JwtAuthGuard)
  @Get('lawyer/lock-status')
  async getLockStatus(@Param('caseId') caseId: string, @Req() req) {
    return this.agreementService.getLockStatus(caseId, req.user.id);
  }

  @UseGuards(JwtAuthGuard)
  @Get('all-versions')
  async findAllVersions(@Param('caseId') caseId: string, @Req() req) {
    return this.agreementService.findAllVersions(caseId, req.user.id);
  }

  @UseGuards(JwtAuthGuard)
  @Get(':documentId/detail')
  getVersionDetail(
    @Param('caseId') caseId: string,
    @Param('documentId') documentId: string,
    @Req() req,
  ) {
    return this.agreementService.getVersionDetail(caseId, documentId, req.user.id);
  }

  /**
   * Serve a version's Word file or PDF as an attachment, behind the same auth
   * as the rest of the case. See `AgreementService.downloadVersionFile` for
   * why the stored bucket URLs could not be used by the client.
   */
  @UseGuards(JwtAuthGuard)
  @Get(':documentId/download/:kind')
  async downloadVersionFile(
    @Param('caseId') caseId: string,
    @Param('documentId') documentId: string,
    @Param('kind') kind: string,
    @Res({ passthrough: true }) res: Response,
    @Req() req,
  ) {
    if (kind !== 'docx' && kind !== 'pdf') {
      throw new BadRequestException('kind must be "docx" or "pdf"');
    }

    const file = await this.agreementService.downloadVersionFile(
      caseId,
      documentId,
      kind,
      req.user.id,
    );

    res.set({
      'Content-Type': file.mimeType,
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Length': String(file.buffer.length),
    });
    return new StreamableFile(file.buffer);
  }

  @UseGuards(JwtAuthGuard)
  @Get('compare')
  async compare(
    @Param('caseId') caseId: string,
    @Query() query: CompareVersionsDto,
    @Req() req,
  ) {
    return this.agreementService.compareVersions(
      caseId,
      req.user.id,
      query.versionA,
      query.versionB,
    );
  }
}
