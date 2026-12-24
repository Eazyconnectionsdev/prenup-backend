// src/cases/cases.controller.ts
import {
  Body,
  Put,
  Patch,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UseGuards,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Response } from 'express';

import { JwtAuthGuard } from '../common/jwt-auth.guard';

import { CasesService } from './cases.service';
import { PartnerLinkConflictOutcome } from './schemas/partner_invite.schema';

import { CreateCaseDto } from './dto/create-case.dto';
import { RemovePartnerDto } from './dto/remove-partner.dto';
import { DeleteInviteeAccountDto } from './dto/delete-invitee-account.dto';
import { ResolvePartnerConflictDto } from './dto/resolve-partner-conflict.dto';

import { InvitePartnerDto } from '../cases/dto/Invite-partner.dto';
import { CompleteOnboardingDto } from './dto/complete-onboarding.dto';
import { assertCmMayAct, assertNotAnotherCasesManager } from './case-manager/cm-action.guard';
import { PayCaseDto } from './dto/pay-case.dto';
import { LawyerMessageDto } from './dto/lawyer-message.dto';
import { SelectLawyerDto } from './dto/select-lawyer.dto';
import { MatrimonialAgreementDto } from './dto/matrimonial-agreement.dto';

// IMPORTANT:
// Use the NEW unified LawyerService.
// Do NOT import the old lawyer-manager service.
import { LawyerService } from '../cases/lawyer-manager/lawyer.service';
import { RequestContext } from '../common/request-context';
import { PaymentsService } from '../payments/payments.service';

@Controller('cases')
export class CasesController {
  constructor(
    private readonly paymentsService: PaymentsService,
    private readonly casesService: CasesService,

    // This is now the unified LawyerService
    private readonly lawyersService: LawyerService,
  ) {}

  // ============================================================
  // AUTH HELPERS
  // ============================================================

  private ensureUser(req: any) {
    const user = req.user;

    if (!user) {
      throw new UnauthorizedException(
        'Authentication required',
      );
    }

    return user;
  }

  /**
   * A case manager edits the couple's forms (and backs them up / reverts them)
   * only while the case is with them for review: not before the couple have
   * handed it over. Admins can still correct a case at any time.
   */
  private async assertCaseManagerMayEdit(caseId: string, user: any) {
    if (user?.role !== 'case_manager') return;
    const c = await this.casesService.findById(caseId);
    if (!c) return;
    assertCmMayAct(c, user, 'review');
  }

  /** A case assigned to another case manager is theirs (or an admin's) to change. */
  private async assertNotAnotherCasesManager(caseId: string, user: any) {
    if (user?.role !== 'case_manager') return;
    const c = await this.casesService.findById(caseId);
    if (c) assertNotAnotherCasesManager(c, user);
  }

  private isPrivilegedRole(role?: string) {
    return (
      role === 'superadmin' ||
      role === 'admin' ||
      role === 'case_manager'
    );
  }

  // ============================================================
  // START A LEGAL MATTER
  // POST /cases
  //
  // This is the only place a Case ID is issued for a client.
  // Idempotent: a client who already has a current case gets it back.
  // ============================================================

  @UseGuards(JwtAuthGuard)
  @Post()
  async create(
    @Req() req: any,
    @Body() body: CreateCaseDto,
  ) {
    const user = this.ensureUser(req);

    const title = body.title;

    return this.casesService.startCase(
      (user.id ?? user._id).toString(),
      title,
    );
  }

  // ============================================================
  // LIST CASES
  // GET /cases
  // ============================================================

  @UseGuards(JwtAuthGuard)
  @Get()
  async list(@Req() req: any) {
    const user = this.ensureUser(req);

    const isPrivileged =
      this.isPrivilegedRole(user.role);

    if (isPrivileged) {
      return this.casesService.findAll({ id: (user.id ?? user._id)?.toString(), role: user.role });
    }

    const mine = await this.casesService.findByUser(
      user.id,
    );
    // Each partner receives only their own pre-lawyer questionnaire answers.
    return Promise.all(mine.map((c) => this.casesService.forViewer(c, user)));
  }

  // ============================================================
  // GET CASE
  // GET /cases/:id
  // ============================================================

  @UseGuards(JwtAuthGuard)
  @Get(':id')
  async findById(
    @Req() req: any,
    @Param('id') id: string,
  ) {
    const user = this.ensureUser(req);

    const c =
      await this.casesService.findById(
        id,
        true,
      );

    if (!c) {
      throw new NotFoundException(
        'Case not found',
      );
    }

    // Staff, the owner, the partner and the assigned lawyers only.
    await this.casesService.assertCanViewCase(c, user);

    // Only the pre-lawyer questionnaire answers this person may read.
    const doc: any = await this.casesService.forViewer(c, user);
    try {
      doc.stages = await this.casesService.getCaseStages(id);
    } catch {
      // stages optional fallback
    }

    return doc;
  }

  @UseGuards(JwtAuthGuard)
  @Get(':id/stages')
  async getStages(
    @Req() req: any,
    @Param('id') id: string,
  ) {
    const user = this.ensureUser(req);

    const c = await this.casesService.findById(id);
    if (!c) {
      throw new NotFoundException('Case not found');
    }
    await this.casesService.assertCanViewCase(c, user);

    return this.casesService.getCaseStages(id);
  }

  // ============================================================
  // INVITE PARTNER
  // POST /cases/:id/invite
  // ============================================================

  @UseGuards(JwtAuthGuard)
  @Post(':id/invite')
  async invite(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: InvitePartnerDto,
  ) {
    const user =
      this.ensureUser(req);

    const c =
      await this.casesService.findById(
        id,
      );

    if (!c) {
      throw new NotFoundException(
        'Case not found',
      );
    }

    const isPrivileged =
      this.isPrivilegedRole(
        user.role,
      );

    const userIdStr =
      (
        user.id ??
        user._id
      )?.toString();

    if (
      !(
        isPrivileged ||
        c.owner?.toString() ===
          userIdStr
      )
    ) {
      throw new ForbiddenException(
        'Forbidden',
      );
    }

    return this.casesService.invite(id, user.id, dto);
  }

  // ============================================================
  // ONBOARDING (user 1 / case owner only)
  // GET  /cases/:id/onboarding
  // POST /cases/:id/onboarding
  // ============================================================

  @UseGuards(JwtAuthGuard)
  @Get(':id/onboarding')
  async getOnboarding(@Req() req: any, @Param('id') id: string) {
    const user = this.ensureUser(req);
    return this.casesService.getOnboarding(id, (user.id ?? user._id).toString());
  }

  @UseGuards(JwtAuthGuard)
  @Post(':id/onboarding')
  async completeOnboarding(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: CompleteOnboardingDto,
  ) {
    const user = this.ensureUser(req);
    return this.casesService.completeOnboarding(
      id,
      (user.id ?? user._id).toString(),
      dto,
    );
  }

  // ============================================================
  // GET INVITE STATUS (what was typed + who actually registered)
  // GET /cases/:id/invite
  // ============================================================

  @UseGuards(JwtAuthGuard)
  @Get(':id/invite')
  async getInvite(@Req() req: any, @Param('id') id: string) {
    const user = this.ensureUser(req);

    const c = await this.casesService.findById(id);
    if (!c) {
      throw new NotFoundException('Case not found');
    }

    const userIdStr = (user.id ?? user._id)?.toString();
    if (
      !(this.isPrivilegedRole(user.role) || c.owner?.toString() === userIdStr)
    ) {
      throw new ForbiddenException('Forbidden');
    }

    return this.casesService.getInvite(
      id,
      this.isPrivilegedRole(user.role),
    );
  }

  // ============================================================
  // REMOVE PARTNER
  // DELETE /cases/:id/partner
  //
  // An admin (or the owner, early on) unlinks the partner so a
  // partner can be invited again. The partner's account is kept.
  // ============================================================

  @UseGuards(JwtAuthGuard)
  @Delete(':id/partner')
  async removePartner(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: RemovePartnerDto,
  ) {
    const user = this.ensureUser(req);

    // Case managers only delete the partner's account (DELETE
    // /cases/:id/invitee-account), which unlinks them as well; removing the
    // link alone is left to the owner (early on) and admins.
    if (user.role === 'case_manager') {
      throw new ForbiddenException(
        "Case managers delete the partner's account instead of only removing them from the case.",
      );
    }

    return this.casesService.removePartner(
      id,
      { id: (user.id ?? user._id).toString(), role: user.role },
      dto?.reason,
    );
  }

  // ============================================================
  // DELETE THE INVITED PARTNER'S ACCOUNT (Case Manager / Admin)
  // DELETE /cases/:id/invitee-account
  //
  // For a partner who already has an account that stops them joining through
  // the invitation. The account is deactivated and its address freed, the
  // partner is unlinked if they had joined, and a fresh invitation is emailed
  // so they can register and join.
  // ============================================================

  @UseGuards(JwtAuthGuard)
  @Delete(':id/invitee-account')
  async deleteInviteeAccount(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: DeleteInviteeAccountDto,
  ) {
    const user = this.ensureUser(req);

    if (!this.isPrivilegedRole(user.role)) {
      throw new ForbiddenException('Forbidden');
    }

    return this.casesService.deleteInviteeAccount(
      id,
      { id: (user.id ?? user._id).toString(), role: user.role },
      dto,
    );
  }

  // ============================================================
  // RESOLVE A HELD PARTNER LINK (Case Manager / Admin)
  // POST /cases/:id/invite/resolve
  // ============================================================

  @UseGuards(JwtAuthGuard)
  @Post(':id/invite/resolve')
  async resolvePartnerConflict(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: ResolvePartnerConflictDto,
  ) {
    const user = this.ensureUser(req);

    if (!this.isPrivilegedRole(user.role)) {
      throw new ForbiddenException('Forbidden');
    }
    await this.assertNotAnotherCasesManager(id, user);

    return this.casesService.resolvePartnerConflict(
      id,
      (user.id ?? user._id).toString(),
      dto.action === 'APPROVE'
        ? PartnerLinkConflictOutcome.APPROVED
        : PartnerLinkConflictOutcome.REJECTED,
      dto.note,
    );
  }

  // ============================================================
  // GET QUESTIONNAIRE SECTION
  // GET /cases/:id/section/:sectionName
  // ============================================================

  @UseGuards(JwtAuthGuard)
  @Get(':id/section/:sectionName')
  async getSection(
    @Req() req: any,
    @Param('id') id: string,
    @Param('sectionName')
    sectionName: string,
  ) {
    const user =
      this.ensureUser(req);

    return this.casesService.getQuestionnaireSection(
      id,
      sectionName,
      user,
    );
  }

  // ============================================================
  // MATRIMONIAL AGREEMENT & INTENTIONS
  // POST /cases/:id/questionnaire/matrimonial-agreement
  //
  // Declared before the generic step route below so this step gets validated
  // against its DTO instead of being stored as a free-form body.
  // ============================================================

  @UseGuards(JwtAuthGuard)
  @Post(':id/questionnaire/matrimonial-agreement')
  async updateMatrimonialAgreement(
    @Req() req: any,
    @Param('id') id: string,
    @Body() body: MatrimonialAgreementDto,
  ) {
    const user = this.ensureUser(req);
    await this.assertCaseManagerMayEdit(id, user);

    return this.casesService.updateQuestionnaireStep(
      id,
      'matrimonial-agreement',
      body,
      user.id ?? user._id,
      this.isPrivilegedRole(user.role),
    );
  }

  // ============================================================
  // UPDATE QUESTIONNAIRE
  // POST /cases/:id/questionnaire/:stepName
  // ============================================================

  @UseGuards(JwtAuthGuard)
  @Post(':id/questionnaire/:stepName')
  async updateQuestionnaireStep(
    @Req() req: any,
    @Param('id') id: string,
    @Param('stepName')
    stepName: string,
    @Body() body: any,
  ) {
    const user =
      this.ensureUser(req);

    const isPrivileged = this.isPrivilegedRole(user.role);
    await this.assertCaseManagerMayEdit(id, user);

    return this.casesService.updateQuestionnaireStep(
      id,
      stepName,
      body,
      user.id ?? user._id,
      isPrivileged,
    );
  }

  // ============================================================
  // PRE-LAWYER QUESTIONNAIRE (per party)
  // POST /cases/:id/pre-lawyer-questionnaire
  //
  // Stores into preQuestionnaireUser1/2 depending on who the actor is, so
  // each partner's answers stay their own.
  // ============================================================

  @UseGuards(JwtAuthGuard)
  @Post(':id/pre-lawyer-questionnaire')
  async submitPreLawyerQuestionnaire(
    @Req() req: any,
    @Param('id') id: string,
    @Body() body: { answers?: string[]; responses?: Record<string, any> },
  ) {
    const user = this.ensureUser(req);

    return this.casesService.submitPreQuestionnaire(
      id,
      (user.id ?? user._id)?.toString(),
      body ?? {},
    );
  }

  // PUT /cases/:id/pre-lawyer-questionnaire/draft
  // Autosave of the partner's own unfinished answers; never submits.
  @UseGuards(JwtAuthGuard)
  @Put(':id/pre-lawyer-questionnaire/draft')
  async savePreLawyerQuestionnaireDraft(
    @Req() req: any,
    @Param('id') id: string,
    @Body() body: { responses?: Record<string, any> },
  ) {
    const user = this.ensureUser(req);
    return this.casesService.savePreQuestionnaireDraft(
      id,
      (user.id ?? user._id)?.toString(),
      body ?? {},
    );
  }

  // ============================================================
  // LAWYER SELECTION (per party)
  // POST /cases/:id/select-lawyer
  //
  // One step: choose the solicitor and introduce yourself. The choice is final;
  // only the case manager can change it (reassign-lawyer).
  // ============================================================

  @UseGuards(JwtAuthGuard)
  @Post(':id/select-lawyer')
  async selectLawyer(
    @Req() req: any,
    @Param('id') id: string,
    @Body() body: SelectLawyerDto,
  ) {
    const user = this.ensureUser(req);

    return this.casesService.selectLawyerForCase(
      id,
      (user.id ?? user._id)?.toString(),
      body?.lawyerId ?? '',
      body?.message,
    );
  }

  // ============================================================
  // MESSAGE A CHOSEN LAWYER (emailed to them)
  // POST /cases/:id/lawyer-message
  //
  // A partner writes to their own lawyer; staff say whose with `side`.
  // ============================================================

  // GET /cases/:id/lawyer-message/recipients?side=P1
  // Where a message would be emailed: the lawyer and the firm's client contact.
  @UseGuards(JwtAuthGuard)
  @Get(':id/lawyer-message/recipients')
  async lawyerMessageRecipients(
    @Req() req: any,
    @Param('id') id: string,
    @Query('side') side?: string,
  ) {
    const user = this.ensureUser(req);
    return this.casesService.lawyerMessageRecipients(
      id,
      { id: (user.id ?? user._id)?.toString(), role: user.role },
      side === 'P1' || side === 'P2' ? side : undefined,
    );
  }

  @UseGuards(JwtAuthGuard)
  @Post(':id/lawyer-message')
  async messageLawyer(
    @Req() req: any,
    @Param('id') id: string,
    @Body() body: LawyerMessageDto,
  ) {
    const user = this.ensureUser(req);

    return this.casesService.messageLawyer(
      id,
      { id: (user.id ?? user._id)?.toString(), role: user.role },
      body,
    );
  }

  // ============================================================
  // UNLOCK CASE
  // POST /cases/:id/unlock
  // ============================================================

  @UseGuards(JwtAuthGuard)
  @Post(':id/unlock')
  async unlockCase(
    @Req() req: any,
    @Param('id') id: string,
  ) {
    const user =
      this.ensureUser(req);

    const isPrivileged =
      this.isPrivilegedRole(
        user.role,
      );

    if (!isPrivileged) {
      throw new ForbiddenException(
        'Only privileged users may unlock cases',
      );
    }
    await this.assertNotAnotherCasesManager(id, user);

    return this.casesService.unlockCase(
      id,
      user.id,
    );
  }

  // ============================================================
  // PAYMENT (the client's own payment screen)
  // GET  /cases/:id/payment   - the service, its price and whether it is paid
  // POST /cases/:id/pay       - take the (dummy) payment and record it
  //
  // Both are for the couple on the case, not for staff. The price is never
  // read from the request: the server prices the chosen service itself.
  // ============================================================

  @UseGuards(JwtAuthGuard)
  @Get(':id/payment')
  async getPayment(
    @Req() req: any,
    @Param('id') id: string,
    @Query('service') service?: string,
  ) {
    const user = this.ensureUser(req);

    return this.casesService.getCasePayment(
      id,
      (user.id ?? user._id).toString(),
      service,
    );
  }

  @UseGuards(JwtAuthGuard)
  @Post(':id/pay')
  async pay(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: PayCaseDto,
  ) {
    const user = this.ensureUser(req);

    return this.casesService.payForCase(
      id,
      (user.id ?? user._id).toString(),
      dto,
    );
  }

  // ============================================================
  // PAYMENT COMPLETED
  // POST /cases/:id/payment-completed
  // ============================================================

  @UseGuards(JwtAuthGuard)
  @Post(':id/payment-completed')
  async paymentCompleted(
    @Req() req: any,
    @Param('id') id: string,
  ) {
    const user =
      this.ensureUser(req);

    // Nothing in the app calls this for a client; it is a staff correction.
    // Letting any signed-in user mark any case paid would skip payment.
    if (!this.isPrivilegedRole(user.role)) {
      throw new ForbiddenException(
        'Only a case manager or an admin can mark a case as paid',
      );
    }
    await this.assertNotAnotherCasesManager(id, user);

    // Recorded as a manual transaction so Finance reports stay complete.
    return this.paymentsService.markPaidManually(id, user);
  }

  // ============================================================
  // SEND JOINT INFORMATION FOR THE PARTNER'S APPROVAL
  // POST /cases/:id/joint-information/submit
  // ============================================================

  @UseGuards(JwtAuthGuard)
  @Post(':id/joint-information/submit')
  async submitJointInformationForReview(
    @Req() req: any,
    @Param('id') id: string,
    @Body('message') message?: string,
  ) {
    const user =
      this.ensureUser(req);

    return this.casesService.submitJointInformationForReview(
      id,
      user.id ?? user._id,
      message,
    );
  }

  // ============================================================
  // ASSIGN CASE MANAGER
  // POST /cases/:id/assign-case-manager
  // ============================================================

  // ============================================================
  // UPDATE CASE / PRIORITY
  // PUT /cases/:id
  // ============================================================

  @UseGuards(JwtAuthGuard)
  @Put(':id')
  async updateCase(
    @Req() req: any,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    const user = this.ensureUser(req);
    await this.assertOwnerOrStaff(id, user);
    await this.assertNotAnotherCasesManager(id, user);
    return this.casesService.updateCase(id, body, user.id ?? user._id, this.isPrivilegedRole(user.role));
  }

  @UseGuards(JwtAuthGuard)
  @Patch(':id')
  async patchCase(
    @Req() req: any,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    const user = this.ensureUser(req);
    await this.assertOwnerOrStaff(id, user);
    await this.assertNotAnotherCasesManager(id, user);
    return this.casesService.updateCase(id, body, user.id ?? user._id, this.isPrivilegedRole(user.role));
  }

  // Changing a case's title or priority is for its owner and for staff.
  private async assertOwnerOrStaff(caseId: string, user: any) {
    const c = await this.casesService.findById(caseId);
    if (!c) {
      throw new NotFoundException('Case not found');
    }
    const isOwner = c.owner?.toString() === (user.id ?? user._id)?.toString();
    if (!isOwner && !this.isPrivilegedRole(user.role)) {
      throw new ForbiddenException('Forbidden');
    }
  }

  @UseGuards(JwtAuthGuard)
  @Post(':id/assign-case-manager')
  async assignCaseManager(
    @Req() req: any,
    @Param('id') id: string,
    @Body('managerId') managerId: string,
    @Body('reason') reason?: string,
  ) {
    const user = this.ensureUser(req);
    const isPrivileged = this.isPrivilegedRole(user.role);
    // Shown in the Case Assignment History; inferred when not given.
    if (typeof reason === 'string' && reason.trim()) {
      RequestContext.set('assignmentReason', reason.trim().slice(0, 500));
    }

    if (!isPrivileged) {
      throw new ForbiddenException(
        'Only admins or case managers may assign cases',
      );
    }
    // An unassigned case can be picked up by any case manager; once it is
    // assigned, only that case manager or an admin can change who has it.
    await this.assertNotAnotherCasesManager(id, user);

    return this.casesService.assignCaseManager(
      id,
      managerId,
      user.id ?? user._id,
      user.role,
    );
  }

  // ============================================================
  // APPROVE CASE
  // POST /cases/:id/approve
  // ============================================================

  @UseGuards(JwtAuthGuard)
  @Post(':id/approve')
  async approveCase(
    @Req() req: any,
    @Param('id') id: string,
  ) {
    const user =
      this.ensureUser(req);

    return this.casesService.approveCaseByUser(
      id,
      user.id,
    );
  }

  // ============================================================
  // REJECT CASE
  // POST /cases/:id/reject
  // ============================================================

  @UseGuards(JwtAuthGuard)
  @Post(':id/reject')
  async rejectCase(
    @Req() req: any,
    @Param('id') id: string,
    @Body('reason') reason: string,
  ) {
    const user =
      this.ensureUser(req);

    return this.casesService.rejectCaseByUser(
      id,
      user.id,
      reason,
    );
  }

  // ============================================================
  // CASE STATUS
  // GET /cases/:id/status
  // ============================================================

  @UseGuards(JwtAuthGuard)
  @Get(':id/status')
  async getStatus(
    @Req() req: any,
    @Param('id') id: string,
  ) {
    const user = this.ensureUser(req);

    const c =
      await this.casesService.findById(
        id,
      );

    if (!c) {
      throw new NotFoundException('Case not found');
    }

    await this.casesService.assertCanViewCase(c, user);

    return {
      workflowStatus: c.workflowStatus,
    };
  }

  // ============================================================
  // GET LAWYERS FOR CASE
  // GET /cases/:id/lawyers
  // ============================================================

  @UseGuards(JwtAuthGuard)
  @Get(':id/lawyers')
  async getLawyersForCase(
    @Req() req: any,
    @Param('id') id: string,
  ) {
    const user =
      this.ensureUser(req);

    const c =
      await this.casesService.findById(
        id,
      );

    if (!c) {
      throw new NotFoundException('Case not found');
    }

    const userIdStr =
      (
        user.id ??
        user._id
      )?.toString();

    const isPrivileged =
      this.isPrivilegedRole(
        user.role,
      );

    if (
      !isPrivileged &&
      c.owner?.toString() !==
        userIdStr &&
      c.invitedUser?.toString() !==
        userIdStr
    ) {
      throw new ForbiddenException('Forbidden');
    }

    // IMPORTANT:
    // This now calls the unified LawyerService.
    const lawyers =
      await this.lawyersService.listAll();

    return {
      total: lawyers.length,
      lawyers,
    };
  }

  // GET /cases/:id/lawyers/:lawyerId/photo
  // The photo on a solicitor's card, for the same people who see the list.
  @UseGuards(JwtAuthGuard)
  @Get(':id/lawyers/:lawyerId/photo')
  async getLawyerPhotoForCase(
    @Req() req: any,
    @Param('id') id: string,
    @Param('lawyerId') lawyerId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const user = this.ensureUser(req);
    const c = await this.casesService.findById(id);
    if (!c) throw new NotFoundException('Case not found');

    const userIdStr = (user.id ?? user._id)?.toString();
    if (
      !this.isPrivilegedRole(user.role) &&
      c.owner?.toString() !== userIdStr &&
      c.invitedUser?.toString() !== userIdStr
    ) {
      throw new ForbiddenException('Forbidden');
    }

    const photo = await this.lawyersService.getPhoto(lawyerId);
    res.set({
      'Content-Type': photo.mimeType,
      'Cache-Control': 'private, max-age=3600',
    });
    return new StreamableFile(photo.buffer);
  }

  // ============================================================
  // CREATE QUESTIONNAIRE BACKUP
  // POST /cases/:id/create-case-backup
  // ============================================================

  @UseGuards(JwtAuthGuard)
  @Post(':id/create-case-backup')
  async createQuestionnaireBackup(
    @Req() req: any,
    @Param('id') id: string,
  ) {
    const user =
      this.ensureUser(req);

    const isPrivileged =
      this.isPrivilegedRole(
        user.role,
      );

    if (!isPrivileged) {
      throw new ForbiddenException(
        'Only case managers may edit questionnaires',
      );
    }
    await this.assertNotAnotherCasesManager(id, user);

    await this.assertCaseManagerMayEdit(id, user);

    return this.casesService.createQuestionnaireBackup(
      id,
      user.id,
    );
  }

  // ============================================================
  // REVERT QUESTIONNAIRE
  // POST /cases/:id/revert-case-backup
  // ============================================================

  @UseGuards(JwtAuthGuard)
  @Post(':id/revert-case-backup')
  async revertQuestionnaire(
    @Req() req: any,
    @Param('id') id: string,
  ) {
    const user =
      this.ensureUser(req);

    const isPrivileged =
      this.isPrivilegedRole(
        user.role,
      );

    if (!isPrivileged) {
      throw new ForbiddenException(
        'Only case managers may revert questionnaires',
      );
    }
    await this.assertNotAnotherCasesManager(id, user);

    await this.assertCaseManagerMayEdit(id, user);

    return this.casesService.revertQuestionnaire(
      id,
      user.id,
    );
  }
}
