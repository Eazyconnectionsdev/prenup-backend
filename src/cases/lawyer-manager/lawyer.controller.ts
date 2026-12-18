import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  UnauthorizedException,
} from '@nestjs/common';

import { Roles } from '../../common/roles.decorator';
import { RolesGuard } from '../../common/roles.guard';


import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';

import { JwtAuthGuard } from '../../common/jwt-auth.guard';

import { LawyerService } from './lawyer.service';
import { MAX_CASE_FILE_BYTES, sendCaseFile } from '../case-files/case-files.service';
import { LawyerCaseGuard } from './lawyer-case.guard';
import { LawyerAction, LawyerActionGuard } from './lawyer-action.guard';
import { LawyerProfileService, MAX_MY_PHOTO_BYTES } from './lawyer-profile.service';
import { ChangeMyPasswordDto, UpdateMyLawyerProfileDto } from './dto/update-my-lawyer-profile.dto';

import { CreateNoteDto } from '../case-manager/dto/create-note.dto';
import { CreateVersionDto } from '../case-manager/dto/create-version.dto';
import { AGREEMENT_UPLOAD, PHOTO_UPLOAD } from '../../common/upload-rules';

/**
 * Who may use the lawyer portal's own routes (dashboard, case lists, "my
 * profile"). Clients are refused: these answer with the caller's lawyer work.
 */
const LAWYER_PORTAL_ROLES = ['lawyer', 'admin', 'superadmin', 'case_manager'];

@Controller('lawyer')
// Routes with a :caseId are limited to staff and the lawyer assigned to that case.
@UseGuards(JwtAuthGuard, LawyerCaseGuard)
export class LawyerController {
  constructor(
    private readonly lawyerService: LawyerService,
    private readonly lawyerProfile: LawyerProfileService,
  ) {}

  private ensureUser(req: any) {
    const user = req.user;

    if (!user) {
      throw new UnauthorizedException(
        'Authentication required',
      );
    }

    return user;
  }

  
  @Roles(
    'admin',
    'superadmin',
    'case_manager',
  )
  @UseGuards(RolesGuard)
  @Post('manage/seed')
  async seedLawyers() {
    return this.lawyerService.seedInitialLawyersIfEmpty();
  }

  // =====================================================
  // CREATE LAWYER + USER LOGIN
  // =====================================================

  @Roles(
    'admin',
    'superadmin',
    'case_manager',
  )
  @UseGuards(RolesGuard)
  @UseInterceptors(
    FileInterceptor('photo', PHOTO_UPLOAD),
  )
  @Post('manage')
  async createLawyer(
    @Req() req: any,

    @UploadedFile()
    file: Express.Multer.File,

    @Body() body: any,
  ) {
    const payload: any = {
      ...body,
    };

    /**
     * Uploaded lawyer photo.
     */
    if (file) {
      payload.avatarUrl =
        `/uploads/lawyers/${file.filename}`;
    }

    /**
     * Password is used only for creating
     * the User login account.
     *
     * It must NOT be saved inside Lawyer.
     */
    const password =
      body.password || undefined;

    delete payload.password;

    /**
     * companyId is used to associate the lawyer
     * with a Company.
     *
     * The service handles creation of:
     *
     * 1. Lawyer document
     * 2. User document
     * 3. Lawyer -> User relationship
     */
    return this.lawyerService.create(
      body.companyId,
      payload,
      password,
    );
  }

  // =====================================================
  // LIST LAWYERS
  // =====================================================

  @Roles(
    'admin',
    'superadmin',
    'case_manager',
  )
  @UseGuards(RolesGuard)
  @Get('manage')
  async listLawyers() {
    return this.lawyerService.listAll();
  }

  // =====================================================
  // GET ONE LAWYER
  // =====================================================

  @Roles(
    'admin',
    'superadmin',
    'case_manager',
  )
  @UseGuards(RolesGuard)
  @Get('manage/:id')
  async getLawyer(
    @Param('id') id: string,
  ) {
    return this.lawyerService.findById(id);
  }

  // =====================================================
  // CREATE LOGIN FOR EXISTING LAWYER
  // =====================================================

  @Roles(
    'admin',
    'superadmin',
    'case_manager',
  )
  @UseGuards(RolesGuard)
  @Post('manage/:id/create-login')
  async createLawyerLogin(
    @Param('id') id: string,

    @Body()
    body: {
      email: string;
      password?: string;
    },
  ) {
    return this.lawyerService.createLoginAccount(
      id,
      body.email,
      body.password,
    );
  }

  // =====================================================
  // UPDATE LAWYER
  // =====================================================

  @Roles(
    'admin',
    'superadmin',
    'case_manager',
  )
  @UseGuards(RolesGuard)
  @Patch('manage/:id')
  async updateLawyer(
    @Param('id') id: string,
    @Body() body: any,
  ) {
    return this.lawyerService.update(
      id,
      body,
    );
  }

  // =====================================================
  // UPDATE LAWYER STATUS
  // =====================================================

  @Roles(
    'admin',
    'superadmin',
    'case_manager',
  )
  @UseGuards(RolesGuard)
  @Patch('manage/:id/status')
  async updateLawyerStatus(
    @Param('id') id: string,

    @Body()
    body: {
      status:
        | 'available'
        | 'unavailable'
        | 'archived';
    },
  ) {
    return this.lawyerService.updateStatus(
      id,
      body.status,
    );
  }

  // =====================================================
  // DELETE LAWYER
  // =====================================================

  @Roles(
    'admin',
    'superadmin',
    'case_manager',
  )
  @UseGuards(RolesGuard)
  @Delete('manage/:id')
  async deleteLawyer(
    @Param('id') id: string,
  ) {
    return this.lawyerService.remove(id);
  }

  // =====================================================
  // DASHBOARD
  // =====================================================

  @Roles(...LAWYER_PORTAL_ROLES)
  @UseGuards(RolesGuard)
  @Get('dashboard')
  async dashboard(
    @Req() req,
  ) {
    const user = this.ensureUser(req);

    return this.lawyerService.dashboard(
      user.id,
    );
  }

  @Roles(...LAWYER_PORTAL_ROLES)
  @UseGuards(RolesGuard)
  @Get('dashboard/stages')
  async stageSummary(
    @Req() req,
  ) {
    const user = this.ensureUser(req);

    return this.lawyerService.stageSummary(
      user.id,
    );
  }

  /**
   * The caller's assigned cases in one workflow stage — what the portal's
   * dashboard cards drill down into (`/lawyer/assigned-cases?status=...`).
   * Declared before the `:caseId` routes so the path is not read as a case id.
   */
  @Roles(...LAWYER_PORTAL_ROLES)
  @UseGuards(RolesGuard)
  @Get('dashboard/stages/:status/cases')
  async stageCases(
    @Req() req,
    @Param('status') status: string,
  ) {
    const user = this.ensureUser(req);

    return this.lawyerService.myCases(
      user.id,
      { status },
    );
  }

  // =====================================================
  // COMPLETED
  // =====================================================

  @Roles(...LAWYER_PORTAL_ROLES)
  @UseGuards(RolesGuard)
  @Get('completed/list')
  async completedCases(
    @Req() req,
  ) {
    const user = this.ensureUser(req);

    return this.lawyerService.completedCases(
      user.id,
    );
  }

  // =====================================================
  // MY CASES (every case assigned to the caller)
  // =====================================================

  /**
   * Every case the signed-in lawyer is assigned to.
   *
   * Defaults to all of them, because the dashboard derives its own stage
   * counts from this response. `?scope=active|completed|all` or
   * `?status=LAWYER_REVIEW,LAWYER_ILA_PENDING` narrows it server-side.
   */
  @Roles(...LAWYER_PORTAL_ROLES)
  @UseGuards(RolesGuard)
  @Get('cases')
  async myCases(
    @Req() req,
    @Query('scope') scope?: string,
    @Query('status') status?: string | string[],
  ) {
    const user = this.ensureUser(req);

    return this.lawyerService.myCases(
      user.id,
      { scope, status },
    );
  }

  // =====================================================
  // MY ASSIGNMENTS (dashboard, Active Cases, Archived Cases)
  // =====================================================

  @Roles(...LAWYER_PORTAL_ROLES)
  @UseGuards(RolesGuard)
  @Get('assignments')
  async assignments(
    @Req() req,
    @Query('scope') scope?: string,
  ) {
    const user = this.ensureUser(req);

    return this.lawyerService.assignments(
      user.id,
      scope === 'archived' ? 'archived' : 'active',
    );
  }

  // ----- The signed-in lawyer's own profile (lawyer portal profile window) -----

  @Roles(...LAWYER_PORTAL_ROLES)
  @UseGuards(RolesGuard)
  @Get('me/profile')
  async myProfile(
    @Req() req,
  ) {
    const user = this.ensureUser(req);

    return this.lawyerProfile.profile(
      user.id,
    );
  }

  @Roles(...LAWYER_PORTAL_ROLES)
  @UseGuards(RolesGuard)
  @Patch('me/profile')
  async updateMyProfile(
    @Req() req,
    @Body() body: UpdateMyLawyerProfileDto,
  ) {
    const user = this.ensureUser(req);
    return this.lawyerProfile.updateMine(user.id, body);
  }

  @Roles(...LAWYER_PORTAL_ROLES)
  @UseGuards(RolesGuard)
  @Post('me/password')
  async changeMyPassword(
    @Req() req,
    @Body() body: ChangeMyPasswordDto,
  ) {
    const user = this.ensureUser(req);
    return this.lawyerProfile.changePassword(user.id, body);
  }

  @Roles(...LAWYER_PORTAL_ROLES)
  @UseGuards(RolesGuard)
  @Post('me/photo')
  @UseInterceptors(FileInterceptor('photo', { limits: { fileSize: MAX_MY_PHOTO_BYTES } }))
  async setMyPhoto(
    @Req() req,
    @UploadedFile() file: Express.Multer.File,
  ) {
    const user = this.ensureUser(req);
    return this.lawyerProfile.setPhoto(user.id, file);
  }

  @Roles(...LAWYER_PORTAL_ROLES)
  @UseGuards(RolesGuard)
  @Get('me/photo')
  async getMyPhoto(
    @Req() req,
    @Res({ passthrough: true }) res: any,
  ) {
    const user = this.ensureUser(req);
    const photo = await this.lawyerProfile.getPhoto(user.id);
    res.set({ 'Content-Type': photo.mimeType, 'Cache-Control': 'private, no-store' });
    return new StreamableFile(photo.buffer);
  }

  @Roles(...LAWYER_PORTAL_ROLES)
  @UseGuards(RolesGuard)
  @Delete('me/photo')
  async removeMyPhoto(
    @Req() req,
  ) {
    const user = this.ensureUser(req);
    return this.lawyerProfile.removePhoto(user.id);
  }

  // =====================================================
  // CASE
  // =====================================================

  @Get(':caseId')
  async caseOverview(
    @Param('caseId') caseId: string,
  ) {
    return this.lawyerService.caseOverview(
      caseId,
    );
  }

  @Get(':caseId/status')
  async status(
    @Param('caseId') caseId: string,
  ) {
    return this.lawyerService.status(
      caseId,
    );
  }

  // =====================================================
  // LAWYER REVIEW
  // =====================================================

  @Post(':caseId/review-complete')
  @UseGuards(LawyerActionGuard)
  @LawyerAction('review')
  async reviewComplete(
    @Req() req,
    @Param('caseId') caseId: string,
  ) {
    const user = this.ensureUser(req);

    return this.lawyerService.reviewComplete(
      caseId,
      user.id,
      req.lawyerSides,
    );
  }

  // =====================================================
  // ILA
  // =====================================================

  @Post(':caseId/request-ila')
  @UseGuards(LawyerActionGuard)
  @LawyerAction('request-ila')
  async requestILA(
    @Req() req,
    @Param('caseId') caseId: string,
  ) {
    const user = this.ensureUser(req);

    return this.lawyerService.requestILA(
      caseId,
      user.id,
    );
  }

  @Post(':caseId/p1-ila')
  @UseGuards(LawyerActionGuard)
  @LawyerAction('p1-ila')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_CASE_FILE_BYTES } }),
  )
  async completeP1ILA(
    @Req() req,
    @Param('caseId') caseId: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    const user = this.ensureUser(req);

    return this.lawyerService.completeP1ILA(
      caseId,
      file,
      user.id,
    );
  }

  @Post(':caseId/p2-ila')
  @UseGuards(LawyerActionGuard)
  @LawyerAction('p2-ila')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_CASE_FILE_BYTES } }),
  )
  async completeP2ILA(
    @Req() req,
    @Param('caseId') caseId: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    const user = this.ensureUser(req);

    return this.lawyerService.completeP2ILA(
      caseId,
      file,
      user.id,
    );
  }

  @Get(':caseId/ila-status')
  async ilaStatus(
    @Param('caseId') caseId: string,
  ) {
    return this.lawyerService.ilaStatus(
      caseId,
    );
  }

  // =====================================================
  // LAWYER SIGNOFF
  // =====================================================

  @Post(':caseId/p1-signoff')
  @UseGuards(LawyerActionGuard)
  @LawyerAction('p1-signoff')
  async p1Signoff(
    @Req() req,
    @Param('caseId') caseId: string,
  ) {
    const user = this.ensureUser(req);

    return this.lawyerService.p1Signoff(
      caseId,
      user.id,
    );
  }

  @Post(':caseId/p2-signoff')
  @UseGuards(LawyerActionGuard)
  @LawyerAction('p2-signoff')
  async p2Signoff(
    @Req() req,
    @Param('caseId') caseId: string,
  ) {
    const user = this.ensureUser(req);

    return this.lawyerService.p2Signoff(
      caseId,
      user.id,
    );
  }

  // =====================================================
  // FINAL CLIENT CONFIRMATION
  // =====================================================

  @Post(':caseId/p1-confirmation')
  @UseGuards(LawyerActionGuard)
  @LawyerAction('p1-confirmation')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_CASE_FILE_BYTES } }),
  )
  async finalP1Confirmation(
    @Req() req,
    @Param('caseId') caseId: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    const user = this.ensureUser(req);

    return this.lawyerService.finalP1Confirmation(
      caseId,
      file,
      user.id,
    );
  }

  @Post(':caseId/p2-confirmation')
  @UseGuards(LawyerActionGuard)
  @LawyerAction('p2-confirmation')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_CASE_FILE_BYTES } }),
  )
  async finalP2Confirmation(
    @Req() req,
    @Param('caseId') caseId: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    const user = this.ensureUser(req);

    return this.lawyerService.finalP2Confirmation(
      caseId,
      file,
      user.id,
    );
  }

  @Get(':caseId/confirmations')
  async confirmations(
    @Param('caseId') caseId: string,
  ) {
    return this.lawyerService.confirmations(
      caseId,
    );
  }

  // =====================================================
  // COMPLETE CASE
  // =====================================================

  @Post(':caseId/complete')
  @UseGuards(LawyerActionGuard)
  @LawyerAction('complete')
  async completeCase(
    @Req() req,
    @Param('caseId') caseId: string,
  ) {
    const user = this.ensureUser(req);

    return this.lawyerService.completeCase(
      caseId,
      user.id,
    );
  }

  // =====================================================
  // DOCUMENTS
  // =====================================================

  @Post(':caseId/documents')
  @UseGuards(LawyerActionGuard)
  @LawyerAction('casework')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_CASE_FILE_BYTES } }),
  )
  async uploadDocument(
    @Req() req,
    @Param('caseId') caseId: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    const user = this.ensureUser(req);

    // A lawyer's file belongs to the partner they act for.
    return this.lawyerService.uploadDocument(
      caseId,
      file,
      user.id,
      req.lawyerSides?.[0] ?? null,
    );
  }

  @Get(':caseId/documents')
  async documents(
    @Req() req,
    @Param('caseId') caseId: string,
  ) {
    return this.lawyerService.documents(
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
    return sendCaseFile(res, await this.lawyerService.openDocument(caseId, documentId, user));
  }

  @Delete(':caseId/documents/:documentId')
  @UseGuards(LawyerActionGuard)
  @LawyerAction('casework')
  async deleteDocument(
    @Req() req,
    @Param('caseId') caseId: string,
    @Param('documentId') documentId: string,
  ) {
    const user = this.ensureUser(req);

    return this.lawyerService.deleteDocument(
      caseId,
      documentId,
      user,
    );
  }

  // =====================================================
  // NOTES
  // =====================================================

  @Post(':caseId/notes')
  @UseGuards(LawyerActionGuard)
  @LawyerAction('casework')
  async addNote(
    @Req() req,
    @Param('caseId') caseId: string,
    @Body() dto: CreateNoteDto,
  ) {
    const user = this.ensureUser(req);

    return this.lawyerService.addNote(
      caseId,
      dto,
      user.id,
    );
  }

  @Get(':caseId/notes')
  async notes(
    @Param('caseId') caseId: string,
  ) {
    return this.lawyerService.notes(
      caseId,
    );
  }

  @Delete(':caseId/notes/:noteId')
  @UseGuards(LawyerActionGuard)
  @LawyerAction('casework')
  async deleteNote(
    @Req() req,
    @Param('caseId') caseId: string,
    @Param('noteId') noteId: string,
  ) {
    const user = this.ensureUser(req);

    return this.lawyerService.deleteNote(
      caseId,
      noteId,
      user.id,
    );
  }

  // =====================================================
  // CASE VERSIONING
  // =====================================================

  @Post(':caseId/versions')
  @UseGuards(LawyerActionGuard)
  @LawyerAction('casework')
  async createVersion(
    @Req() req,
    @Param('caseId') caseId: string,
    @Body() dto: CreateVersionDto,
  ) {
    const user = this.ensureUser(req);

    return this.lawyerService.createVersion(
      caseId,
      dto,
      user.id,
    );
  }

  @Get(':caseId/versions')
  async versions(
    @Param('caseId') caseId: string,
  ) {
    return this.lawyerService.versions(
      caseId,
    );
  }

  @Get(':caseId/versions/:versionId')
  async version(
    @Param('versionId') versionId: string,
  ) {
    return this.lawyerService.version(
      versionId,
    );
  }

  @Get(':caseId/versions/compare')
  async compareVersions(
    @Param('caseId') caseId: string,
    @Query('from') from: string,
    @Query('to') to: string,
  ) {
    return this.lawyerService.compareVersions(
      caseId,
      from,
      to,
    );
  }

  @Get(':caseId/changesets')
  async changeSets(
    @Param('caseId') caseId: string,
  ) {
    return this.lawyerService.changeSets(
      caseId,
    );
  }

  // =====================================================
  // AGREEMENT VERSIONS
  // =====================================================

  @Get(':caseId/agreements')
  async agreements(
    @Param('caseId') caseId: string,
  ) {
    return this.lawyerService.agreements(
      caseId,
    );
  }

  @Post(':caseId/agreements')
  @UseGuards(LawyerActionGuard)
  @LawyerAction('casework')
  @UseInterceptors(
    FileInterceptor('file', AGREEMENT_UPLOAD),
  )
  async uploadAgreement(
    @Req() req,
    @Param('caseId') caseId: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    const user = this.ensureUser(req);

    return this.lawyerService.uploadAgreement(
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
    return this.lawyerService.compareAgreements(
      caseId,
      left,
      right,
    );
  }

  // =====================================================
  // TIMELINE
  // =====================================================

  @Get(':caseId/timeline')
  async timeline(
    @Param('caseId') caseId: string,
  ) {
    return this.lawyerService.timeline(
      caseId,
    );
  }

  @Get(':caseId/audit-log')
  async auditLog(
    @Param('caseId') caseId: string,
  ) {
    return this.lawyerService.auditLog(
      caseId,
    );
  }
}