import { CmAction, CmActionGuard } from './cm-action.guard';
// src/case-manager/case-manager.controller.ts

import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  UnauthorizedException,
  Query,
} from '@nestjs/common';

import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';

import { JwtAuthGuard } from '../../common/jwt-auth.guard';
import { Roles } from '../../common/roles.decorator';
import { RolesGuard } from '../../common/roles.guard';

import { CaseManagerService } from './case-manager.service';
import { MAX_CASE_FILE_BYTES, sendCaseFile } from '../case-files/case-files.service';

import { AssignLawyersDto } from './dto/assign-lawyers.dto';
import { ReassignLawyerDto } from './dto/reassign-lawyer.dto';
import { IlaResetDto } from './dto/ila-reset.dto';
import { ReturnDraftDto } from './dto/return-draft.dto';
import { ApproveCaseDto } from './dto/approve-case.dto';
import { CreateNoteDto } from './dto/create-note.dto';
import { CreateVersionDto } from './dto/create-version.dto';
import { AGREEMENT_UPLOAD } from '../../common/upload-rules';
import { RequestCoupleApprovalDto } from './dto/request-couple-approval.dto';

@Controller('case-manager')
// Every route here acts on any case (list, approve, assign lawyers, return to
// draft...), so the whole controller is staff-only, not just "logged in".
@Roles('superadmin', 'admin', 'case_manager')
@UseGuards(JwtAuthGuard, RolesGuard)
export class CaseManagerController {
  constructor(
    private readonly caseManagerService: CaseManagerService,
  ) { }

  private ensureUser(req: any) {
    const user = req.user;

    if (!user) {
      throw new UnauthorizedException(
        'Authentication required',
      );
    }

    return user;
  }

  @Get('cases')
  async getAllCases(@Req() req) {
    const user = this.ensureUser(req);
    return this.caseManagerService.getAllCases(user.id ?? user._id, user.role);
  }

  // =====================================================
  // DASHBOARD
  // =====================================================

  @Get('dashboard')
  async getDashboard(
    @Req() req,
  ) {
    const user = this.ensureUser(req);

    return this.caseManagerService.getDashboard(
      user.id,
    );
  }

  @Get('dashboard/stages')
  async getStageSummary(
    @Req() req,
  ) {
    const user = this.ensureUser(req);

    return this.caseManagerService.getStageSummary(
      user.id,
    );
  }


  @Get('dashboard/stages/:status/cases')
  async getCasesByStatus(
    @Param('status') status: string,
    @Req() req,
  ) {
    const user = this.ensureUser(req);

    return this.caseManagerService.getCasesByStatus(
      user.id ?? user._id,
      status,
      user.role,
    );
  }


  // =====================================================
  // CASE OVERVIEW
  // =====================================================

  @Get(':caseId')
  async getCaseOverview(
    @Param('caseId') caseId: string,
  ) {
    return this.caseManagerService.getCaseOverview(
      caseId,
    );
  }

  @Get(':caseId/status')
  async getCaseStatus(
    @Param('caseId') caseId: string,
  ) {
    return this.caseManagerService.getCaseStatus(
      caseId,
    );
  }

  // =====================================================
  // CM REVIEW
  // =====================================================

  @Post(':caseId/return-draft')
  @UseGuards(CmActionGuard)
  @CmAction('return')
  async returnToDraft(
    @Req() req,
    @Param('caseId') caseId: string,
    @Body() dto: ReturnDraftDto,
  ) {
    const user = this.ensureUser(req);

    return this.caseManagerService.returnToDraft(
      caseId,
      dto,
      user.id,
    );
  }

  @Post(':caseId/approve')
  @UseGuards(CmActionGuard)
  @CmAction('review')
  async approveCase(
    @Req() req,
    @Param('caseId') caseId: string,
    @Body() dto: ApproveCaseDto,
  ) {
    const user = this.ensureUser(req);

    return this.caseManagerService.approveCase(
      caseId,
      dto,
      user.id,
    );
  }

  // =====================================================
  // COUPLE APPROVALS
  // =====================================================

  @Post(':caseId/request-couple-approval')
  @UseGuards(CmActionGuard)
  @CmAction('review')
  async requestCoupleApproval(
    @Req() req,
    @Param('caseId') caseId: string,
    @Body() dto: RequestCoupleApprovalDto,
  ) {
    const user = this.ensureUser(req);

    return this.caseManagerService.requestCoupleApproval(
      caseId,
      user.id,
      dto?.emailMessage,
    );
  }

  @Post(':caseId/p1-confirmation')
  @UseGuards(CmActionGuard)
  @CmAction('review')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_CASE_FILE_BYTES } }),
  )
  async uploadP1Confirmation(
    @Req() req,
    @Param('caseId') caseId: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    const user = this.ensureUser(req);

    return this.caseManagerService.uploadP1Confirmation(
      caseId,
      file,
      user.id,
    );
  }

  @Post(':caseId/p2-confirmation')
  @UseGuards(CmActionGuard)
  @CmAction('review')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_CASE_FILE_BYTES } }),
  )
  async uploadP2Confirmation(
    @Req() req,
    @Param('caseId') caseId: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    const user = this.ensureUser(req);

    return this.caseManagerService.uploadP2Confirmation(
      caseId,
      file,
      user.id,
    );
  }

  @Get(':caseId/confirmations')
  async getConfirmations(
    @Param('caseId') caseId: string,
  ) {
    return this.caseManagerService.getConfirmations(
      caseId,
    );
  }

  // =====================================================
  // LAWYER ASSIGNMENT
  // =====================================================

  @Get(':caseId/available-lawyers')
  async availableLawyers(
    @Param('caseId') caseId: string,
  ) {
    return this.caseManagerService.availableLawyers(
      caseId,
    );
  }

  @Post(':caseId/reassign-lawyer')
  @UseGuards(CmActionGuard)
  @CmAction('lawyer-change')
  async reassignLawyer(
    @Req() req,
    @Param('caseId') caseId: string,
    @Body() dto: ReassignLawyerDto,
  ) {
    const user = this.ensureUser(req);
    return this.caseManagerService.reassignLawyer(caseId, dto, user.id, user.role);
  }

  // Reset one partner's solicitor selection: they choose again themselves.
  @Post(':caseId/reset-lawyer-selection')
  @UseGuards(CmActionGuard)
  @CmAction('ila-reset')
  async resetLawyerSelection(
    @Req() req,
    @Param('caseId') caseId: string,
    @Body() dto: IlaResetDto,
  ) {
    const user = this.ensureUser(req);
    return this.caseManagerService.resetLawyerSelection(caseId, dto, { id: String(user.id ?? user._id), role: user.role });
  }

  // Reopen one partner's submitted pre-lawyer questionnaire.
  @Post(':caseId/reopen-pre-lawyer-questionnaire')
  @UseGuards(CmActionGuard)
  @CmAction('ila-reset')
  async reopenPreQuestionnaire(
    @Req() req,
    @Param('caseId') caseId: string,
    @Body() dto: IlaResetDto,
  ) {
    const user = this.ensureUser(req);
    return this.caseManagerService.reopenPreQuestionnaire(caseId, dto, { id: String(user.id ?? user._id), role: user.role });
  }

  @Post(':caseId/assign-lawyers')
  @UseGuards(CmActionGuard)
  @CmAction('pre-lawyer')
  async assignLawyers(
    @Req() req,
    @Param('caseId') caseId: string,
    @Body() dto: AssignLawyersDto,
  ) {
    const user = this.ensureUser(req);

    return this.caseManagerService.assignLawyers(
      caseId,
      dto,
      user.id,
    );
  }

  // =====================================================
  // DOCUMENTS
  // =====================================================

  @Post(':caseId/documents')
  @UseGuards(CmActionGuard)
  @CmAction('casework')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_CASE_FILE_BYTES } }),
  )
  async uploadDocument(
    @Req() req,
    @Param('caseId') caseId: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    const user = this.ensureUser(req);

    return this.caseManagerService.uploadDocument(
      caseId,
      file,
      user.id,
    );
  }

  @Get(':caseId/documents')
  async getDocuments(
    @Req() req,
    @Param('caseId') caseId: string,
  ) {
    return this.caseManagerService.getDocuments(
      caseId,
      this.ensureUser(req),
    );
  }

  @Get(':caseId/documents/:documentId/download')
  async downloadDocument(
    @Req() req,
    @Param('caseId') caseId: string,
    @Param('documentId') documentId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const user = this.ensureUser(req);
    return sendCaseFile(res, await this.caseManagerService.openDocument(caseId, documentId, user));
  }

  @Delete(':caseId/documents/:documentId')
  @UseGuards(CmActionGuard)
  @CmAction('casework')
  async deleteDocument(
    @Req() req,
    @Param('caseId') caseId: string,
    @Param('documentId') documentId: string,
  ) {
    const user = this.ensureUser(req);

    return this.caseManagerService.deleteDocument(
      caseId,
      documentId,
      user,
    );
  }

  // =====================================================
  // NOTES
  // =====================================================

  @Post(':caseId/notes')
  @UseGuards(CmActionGuard)
  @CmAction('casework')
  async addNote(
    @Req() req,
    @Param('caseId') caseId: string,
    @Body() dto: CreateNoteDto,
  ) {
    const user = this.ensureUser(req);

    return this.caseManagerService.addNote(
      caseId,
      dto,
      user.id,
    );
  }

  @Get(':caseId/notes')
  async getNotes(
    @Param('caseId') caseId: string,
  ) {
    return this.caseManagerService.getNotes(
      caseId,
    );
  }

  @Delete(':caseId/notes/:noteId')
  @UseGuards(CmActionGuard)
  @CmAction('casework')
  async deleteNote(
    @Req() req,
    @Param('caseId') caseId: string,
    @Param('noteId') noteId: string,
  ) {
    const user = this.ensureUser(req);

    return this.caseManagerService.deleteNote(
      caseId,
      noteId,
      user.id,
    );
  }

  // =====================================================
  // VERSIONING
  // =====================================================

  @Post(':caseId/versions')
  @UseGuards(CmActionGuard)
  @CmAction('review')
  async createVersion(
    @Req() req,
    @Param('caseId') caseId: string,
    @Body() dto: CreateVersionDto,
  ) {
    const user = this.ensureUser(req);

    return this.caseManagerService.createVersion(
      caseId,
      dto,
      user.id,
    );
  }

  @Get(':caseId/versions')
  async getVersions(
    @Param('caseId') caseId: string,
  ) {
    return this.caseManagerService.getVersions(
      caseId,
    );
  }

  @Get(':caseId/versions/:versionId')
  async getVersion(
    @Param('caseId') caseId: string,
    @Param('versionId') versionId: string,
  ) {
    return this.caseManagerService.getVersion(
      caseId,
      versionId,
    );
  }

  @Get(':caseId/versions/compare')
  async compareVersions(
    @Param('caseId') caseId: string,
    @Query('from') from: string,
    @Query('to') to: string,
  ) {
    return this.caseManagerService.compareVersions(
      caseId,
      from,
      to,
    );
  }

  @Get(':caseId/changesets')
  async getChangeSets(
    @Param('caseId') caseId: string,
  ) {
    return this.caseManagerService.getChangeSets(
      caseId,
    );
  }

  @Get(':caseId/agreements')
  async agreementVersions(
    @Param('caseId') caseId: string,
  ) {
    return this.caseManagerService.agreementVersions(
      caseId,
    );
  }

  @Post(':caseId/agreements')
  @UseGuards(CmActionGuard)
  @CmAction('review')
  @UseInterceptors(
    FileInterceptor('file', AGREEMENT_UPLOAD),
  )
  async uploadAgreement(
    @Req() req,
    @Param('caseId') caseId: string,
    @UploadedFile() file: any,
  ) {
    const user = this.ensureUser(req);

    return this.caseManagerService.uploadAgreement(
      caseId,
      file,
      user.id,
    );
  }

  @Get(':caseId/agreements/compare')
  async compareAgreements(
    @Param('caseId') caseId: string,
    @Query('left') left: string,
    @Query('right') right: string,
  ) {
    return this.caseManagerService.compareAgreements(
      caseId,
      left,
      right,
    );
  }

  @Get(':caseId/timeline')
  async timeline(
    @Param('caseId') caseId: string,
  ) {
    return this.caseManagerService.timeline(
      caseId,
    );
  }

  @Get(':caseId/audit-log')
  async auditLog(
    @Param('caseId') caseId: string,
  ) {
    return this.caseManagerService.auditLog(
      caseId,
    );
  }

  @Post(':caseId/archive')
  @UseGuards(CmActionGuard)
  @CmAction('archive')
  async archiveCase(
    @Req() req,
    @Param('caseId') caseId: string,
  ) {
    const user = this.ensureUser(req);

    return this.caseManagerService.archiveCase(
      caseId,
      user.id,
    );
  }

  @Get('completed/list')
  async completedCases(
    @Req() req,
  ) {
    const user = this.ensureUser(req);

    return this.caseManagerService.completedCases(
      user.id,
    );
  }

  @Get('ready-for-archive/list')
  async readyForArchive(
    @Req() req,
  ) {
    const user = this.ensureUser(req);

    return this.caseManagerService.readyForArchive(
      user.id,
    );
  }



}