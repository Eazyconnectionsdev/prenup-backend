
import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
  NotFoundException,
  UnauthorizedException,
  Put,
  Delete,
  Param,
} from '@nestjs/common';

import type { Response, Request } from 'express';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { RequestResetDto } from './dto/request-reset.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { ValidateResetTokenDto } from './dto/validate-reset-token.dto';
import { CasesService } from '../cases/cases.service';
import { JwtAuthGuard } from '../common/jwt-auth.guard';
import { UpdateUserDto } from './dto/update-user.dto';

import { AcceptInviteDto } from './dto/accept-invite.dto';
import { AcceptExistingInviteDto } from './dto/accept-existing-invite.dto';
import { PartnerInviteService } from '../cases/partner-invite.service';
import { VerifyOtpDto } from './dto/verify-otp.dto';
import { ResendOtpDto } from './dto/resend-otp.dto';
import { UsersService } from '../users/users.service';
import { LocationService } from '../common/location.service';
import { SecurityEventService } from '../tracking/security-event.service';
import { GoogleAuthDto } from './dto/google-auth.dto';
import { GoogleAuthService } from './google-auth.service';

// import cookie helpers from same folder (adjust path if you put cookie.utils elsewhere)
import { DEFAULT_COOKIE_OPTIONS, cookieOptionsWithMaxAge } from './cookie.utils';

@Controller('auth')
export class AuthController {
  constructor(
    private authService: AuthService,
    private casesService: CasesService,
    private usersService: UsersService,
    private partnerInviteService: PartnerInviteService,
    private locationService: LocationService,
    private securityEvents: SecurityEventService,
    private googleAuth: GoogleAuthService,
  ) { }

  @Post('register')
  @HttpCode(201)
  async register(@Body() dto: RegisterDto, @Req() req: Request) {
    const result = await this.authService.registerAndSendOtp(dto, req.ip);
    return {
      message: 'Registration successful. An OTP has been sent to your email for verification.',
      email: result.email,
      expiresAt: result.expiresAt,
      success: true
    };
  }

  @Post('login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {

    const user = await this.authService.validateUser(dto.email, dto.password);
    if (!user) {
      // The reason is only recorded in the audit log; the response stays
      // generic so it does not reveal which emails exist.
      const known = await this.usersService.findByEmail(dto.email?.trim()).catch(() => null);
      void this.securityEvents.loginFailed(
        dto.email,
        known ? 'Incorrect password' : 'Unknown email address',
        known,
      );
      throw new UnauthorizedException('Invalid credentials');
    }

    if (!user.emailVerified) {
      void this.securityEvents.loginFailed(dto.email, 'Email not verified', user);
      throw new UnauthorizedException('Email not verified. Please verify via OTP sent to your email.');
    }

    // Only reached with the right password, so this does not reveal which emails exist.
    if (user.active === false) {
      void this.securityEvents.loginFailed(dto.email, 'Account deactivated', user);
      throw new UnauthorizedException('This account has been deactivated. Please contact support.');
    }

    void this.usersService.recordLogin((user._id as any).toString());
    void this.securityEvents.loginSucceeded(user);

    // Capture login location (fire-and-forget)
    void this.locationService.capture(
      (user._id as any)?.toString?.() ?? String(user._id),
      req.ip,
      'login',
    );

    const userCase = await this.casesService.findByCaseId(user.inviteCaseId);

    const signed = this.authService.signUser(user);
    const token = signed.token;
    const expiresAt = signed.expiresAt;
    const maxAge = expiresAt
      ? Math.max(0, expiresAt - Date.now())
      : 7 * 24 * 60 * 60 * 1000;

    // use centralized cookie options with maxAge
    res.cookie('access_token', token, cookieOptionsWithMaxAge(maxAge));

    return {
      success: true,
      user: {
        _id: user._id?.toString ? user._id.toString() : user._id,
        firstName: user?.firstName,
        middleName: user?.middleName,
        lastName: user?.lastName,
        email: user.email,
        phone: user?.phone,
        suffix: user?.suffix,
        dateOfBirth: user?.dateOfBirth ? user?.dateOfBirth.toISOString() : null,
        role: user.role,
        inviteCaseId: user.inviteCaseId,
        invitedBy: user.invitedBy,
        invitedUser: user.invitedUser,
        endUserType: user.endUserType,
        acceptedTerms: !!user?.acceptedTerms,
        marketingConsent: !!user?.marketingConsent,
        paymentDone: !!(user as any)?.paymentDone,
      },
      caseId:
        userCase && (userCase._id || userCase.id)
          ? userCase._id
            ? userCase._id.toString()
            : userCase.id.toString()
          : null,
    };
  }

  // "Continue with Google" (clients only): signs in, or from the register
  // page creates the account. Same session cookie and answer as /login.
  @Post('google')
  @HttpCode(200)
  async google(@Body() dto: GoogleAuthDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    // A token Google did not sign (or for another app) is not a sign-in
    // attempt for any account, so it is not put on an account's record.
    const identity = await this.googleAuth.verify(dto.credential);

    let result: Awaited<ReturnType<GoogleAuthService['authenticate']>>;
    try {
      result = await this.googleAuth.authenticate(identity, dto, req.ip);
    } catch (err) {
      const known = await this.usersService.findByEmail(identity.email).catch(() => null);
      void this.securityEvents.loginFailed(
        identity.email,
        `Google sign-in refused: ${(err as any)?.message || 'error'}`,
        known,
      );
      throw err;
    }

    const { user, isNewUser } = result;
    const userId = (user._id as any).toString();
    void this.usersService.recordLogin(userId);
    void this.securityEvents.loginSucceeded(
      user,
      isNewUser ? 'Created an account with Google and logged in' : 'Logged in with Google',
    );
    void this.locationService.capture(userId, req.ip, 'login');

    const signed = this.authService.signUser(user);
    const maxAge = signed.expiresAt ? Math.max(0, signed.expiresAt - Date.now()) : 7 * 24 * 60 * 60 * 1000;
    res.cookie('access_token', signed.token, cookieOptionsWithMaxAge(maxAge));

    const userCase = await this.casesService.findByCaseId(user.inviteCaseId);
    return {
      success: true,
      isNewUser,
      user: {
        _id: userId,
        firstName: user.firstName,
        middleName: user.middleName,
        lastName: user.lastName,
        email: user.email,
        phone: (user as any).phone,
        suffix: user.suffix,
        dateOfBirth: user.dateOfBirth ? user.dateOfBirth.toISOString() : null,
        role: user.role,
        inviteCaseId: user.inviteCaseId,
        invitedBy: user.invitedBy,
        invitedUser: user.invitedUser,
        endUserType: user.endUserType,
        acceptedTerms: !!(user as any).acceptedTerms,
        marketingConsent: !!(user as any).marketingConsent,
        paymentDone: !!(user as any).paymentDone,
      },
      caseId: userCase?._id ? String(userCase._id) : null,
    };
  }

  @Post('logout')
  @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const owner = await this.authService.sessionOwner((req as any).cookies?.access_token);
    if (owner) void this.securityEvents.loggedOut(owner);
    // clearCookie must match domain/path/sameSite/secure used when setting
    res.clearCookie('access_token', { ...DEFAULT_COOKIE_OPTIONS, path: '/' });
    return { success: true };
  }

  @Post('request-reset')
  @HttpCode(200)
  async requestReset(@Body() dto: RequestResetDto) {
    await this.authService.requestPasswordReset(dto.email);
    // Deliberately identical for known and unknown emails.
    return {
      success: true,
      message:
        'If an account exists for that email, a password reset link is on its way.',
    };
  }

  // Lets the reset page tell a usable link from a stale one before the user
  // types a new password.
  @Post('validate-reset-token')
  @HttpCode(200)
  async validateResetToken(@Body() dto: ValidateResetTokenDto) {
    const result = await this.authService.validateResetToken(
      dto.email,
      dto.token,
    );
    return { success: true, ...result };
  }

  @Post('reset-password')
  @HttpCode(200)
  async resetPassword(@Body() dto: ResetPasswordDto) {
    const user = await this.authService.resetPassword(dto.email, dto.token, dto.newPassword);
    void this.securityEvents.passwordChanged(user, 'Reset password (emailed link)');
    return {
      success: true,
      message: 'Your password has been reset. You can now sign in.',
    };
  }


  @Post('verify-otp')
  @HttpCode(200)
  async verifyOtp(@Body() dto: VerifyOtpDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    let signed: Awaited<ReturnType<AuthService['verifyRegistrationOtp']>>;
    try {
      signed = await this.authService.verifyRegistrationOtp(dto.email, dto.otp, req.ip);
    } catch (err) {
      void this.securityEvents.loginFailed(
        dto.email,
        `Verification code rejected: ${(err as any)?.message || 'invalid'}`,
      );
      throw err;
    }

    const token = signed.token;
    const expiresAt = signed.expiresAt;
    const maxAge = expiresAt
      ? Math.max(0, expiresAt - Date.now())
      : 7 * 24 * 60 * 60 * 1000;

    // include domain and other matching options
    res.cookie('access_token', token, cookieOptionsWithMaxAge(maxAge));

    const userDoc = await this.usersService.findById(signed.user._id);
    if (!userDoc) {
      throw new NotFoundException('User not found after verification');
    }
    // The one-time email code is the second factor here.
    void this.securityEvents.loginSucceeded(userDoc, 'Logged in with a one-time email code (OTP)');

    const userCase = await this.casesService.findByCaseId(userDoc.inviteCaseId);

    return {
      success: true,
      user: {
        _id: userDoc._id?.toString ? userDoc._id.toString() : userDoc._id,
        firstName: userDoc?.firstName,
        middleName: userDoc?.middleName,
        lastName: userDoc?.lastName,
        email: userDoc.email,
        phone: userDoc?.phone,
        suffix: userDoc?.suffix,
        dateOfBirth: userDoc?.dateOfBirth ? userDoc.dateOfBirth.toISOString() : null,
        role: userDoc.role,
        inviteCaseId: userDoc.inviteCaseId,
        invitedBy: userDoc.invitedBy,
        invitedUser: userDoc.invitedUser,
        endUserType: userDoc.endUserType,
        acceptedTerms: !!userDoc?.acceptedTerms,
        marketingConsent: !!userDoc?.marketingConsent,
        paymentDone: !!(userDoc as any)?.paymentDone,
      },
      caseId:
        userCase && (userCase._id || userCase.id)
          ? userCase._id
            ? userCase._id.toString()
            : userCase.id.toString()
          : null,
    };
  }

  @Post('resend-otp')
  @HttpCode(200)
  async resendOtp(@Body() dto: ResendOtpDto) {
    await this.authService.resendRegistrationOtp(dto.email);
    return { message: 'If that email exists and is unverified, a new OTP was sent.' };
  }

  @Get('invite-info')
  async inviteInfo(
    @Query('caseId') caseId: string,
    @Query('token') token: string,
  ) {
    const info = await this.partnerInviteService.openByToken(caseId, token);

    // Only reachable with a valid token, so the invitee may be told that they
    // already have an account: they sign in to accept instead of registering.
    const existing = await this.usersService.findByEmail(info.email);
    return { ...info, accountExists: !!existing };
  }

  // Signed-in invitee: what accepting would do (including what happens to a
  // case they already have).
  @UseGuards(JwtAuthGuard)
  @Get('invite-preview')
  async invitePreview(
    @Req() req,
    @Query('caseId') caseId: string,
    @Query('token') token?: string,
  ) {
    return this.casesService.previewInviteForUser(req.user.id, caseId, token);
  }

  // Signed-in invitee with an existing account accepts the invitation.
  @UseGuards(JwtAuthGuard)
  @Post('accept-invite/existing')
  @HttpCode(200)
  async acceptInviteExisting(@Req() req, @Body() dto: AcceptExistingInviteDto) {
    return this.casesService.acceptInviteAsExistingUser(
      req.user.id,
      dto.caseId,
      dto.token,
      !!dto.confirmSetAsideOwnCase,
    );
  }

  // An open invitation addressed to the signed-in user's email, if any.
  @UseGuards(JwtAuthGuard)
  @Get('pending-invite')
  async pendingInvite(@Req() req) {
    return this.casesService.pendingInviteFor(req.user.id);
  }

  @Post('accept-invite')
  async acceptInvite(
    @Body() dto: AcceptInviteDto,
    @Req() req: Request,
  ) {
    return this.authService.acceptInvite(
      dto.caseId,
      dto.token,
      dto.password,
      {
        firstName: dto.firstName,
        lastName: dto.lastName,
        email: dto.email,
        phone: dto.phone,
      },
      req.ip,
    );
  }

  @UseGuards(JwtAuthGuard)
  @Delete('/delete-partner')
  async deletePartner(@Req() req) {
    return this.authService.deletePartner(req.user.id);
  }

  @UseGuards(JwtAuthGuard)
  @Get('me')
  @HttpCode(200)
  async me(@Req() req: Request & { user?: any }) {
    const user = await this.authService.getUserProfile(req.user.id);
    return { user };
  }

  @UseGuards(JwtAuthGuard)
  @Put('update-details')
  async updateDetails(@Req() req, @Body() dto: UpdateUserDto) {
    const user = await this.authService.updateUserProfile(req.user.id, dto);
    return user;
  }
}
