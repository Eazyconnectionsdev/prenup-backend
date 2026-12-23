import {
  Injectable,
  BadRequestException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import crypto from 'crypto';
import { ConfigService } from '@nestjs/config';
import { UsersService } from '../users/users.service';
import { MailService } from '../mail/mail.service';
import { CasesService } from '../cases/cases.service';
import { PartnerInviteService } from '../cases/partner-invite.service';
import { Model, Types } from 'mongoose';
import { InjectModel } from '@nestjs/mongoose';
import { User, UserDocument } from 'src/users/schemas/user.schema';
import { UpdateUserDto } from './dto/update-user.dto';
import { LocationService } from '../common/location.service';


@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  private static readonly RESEND_COOLDOWN_MS = 60 * 1000;

  /** Tries allowed against one emailed sign-up code. */
  private static readonly MAX_OTP_TRIES = 5;

  // One answer for an unknown address, a verified one, a wrong code and too
  // many tries, so the check cannot be used to find out who has an account.
  private static readonly OTP_REFUSED =
    'That code is not right, or it is no longer valid. After 5 wrong tries, request a new code.';

  private static readonly DUMMY_HASH =
    '$2b$10$CwTycUXWue0Thq9StjUM0uJ8.4V8y1o0xqJ1vYk0M3m1m2uZ5s3gC';

  constructor(
    private jwtService: JwtService,
    private usersService: UsersService,
    private mailService: MailService,
    private config: ConfigService,
    private casesService: CasesService,
    private partnerInviteService: PartnerInviteService,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    private locationService: LocationService,
  ) { }

  async registerAndSendOtp(dto: any, ip?: string) {
    const {
      email,
      password,
      firstName,
      middleName,
      lastName,
      phone,
      marketingConsent = false,
      acceptedTerms,
    } = dto;

    if (!acceptedTerms) {
      throw new BadRequestException(
        'You must accept the Terms & Conditions and Privacy Policy',
      );
    }

    const normalizedEmail = email?.toLowerCase?.();
    if (!normalizedEmail) throw new BadRequestException('Email required');

    const existing = await this.usersService.findByEmail(normalizedEmail);
    if (existing) {
      throw new BadRequestException('Email already registered');
    }

    const passwordHash = await this.usersService.hashPassword(password);

    const user = await this.usersService.create({
      email: normalizedEmail,
      passwordHash,
      firstName,
      middleName,
      lastName,
      // Never trust client-supplied role / endUserType on public signup.
      role: 'end_user',
      // Provisional label for the screens only. Registering does not make
      // anyone Partner 1: the first successful payment does (case-roles.ts).
      endUserType: 'user1',
      phone: phone?.trim(),
      marketingConsent: !!marketingConsent,
      acceptedTerms: true,
      emailVerified: false,
    } as any);

    // No case is created here. A Case ID is issued only when the client
    // starts a legal matter (POST /cases); an account is not a matter, and a
    // partner who is invited later must be able to join someone else's case
    // without ever having been given one of their own.

    // Capture registration location (fire-and-forget)
    void this.locationService.capture(user._id.toString(), ip, 'registration');

    const otpResult = await this.generateAndSendVerificationOtp(user);

    return {
      email: user.email,
      expiresAt: otpResult.expiresAt,
    };
  }

  async generateAndSendVerificationOtp(user: any) {
    const otpLength = Number(this.config.get('OTP_LENGTH') || 6);
    const otp = this.generateNumericOtp(otpLength);
    const expires = new Date(
      Date.now() +
      Number(this.config.get('OTP_EXPIRY_MINUTES') || 10) * 60 * 1000,
    );

    // Stored only as a keyed hash: the database never holds the code itself.
    await this.usersService.setEmailVerificationOtp(
      user._id.toString(),
      this.hashOtp(user._id.toString(), otp),
      expires,
    );

    // attempt to send OTP email (don't fail registration if emailing fails)
    try {
      // EM-001: the welcome email carries the code.
      await this.mailService.sendVerificationOtp(user.email, otp, {
        expiresAt: expires,
        firstName: user.firstName,
      });
    } catch (err) {
      // log and continue; user can resend OTP
      this.logger.error('Failed to send verification OTP', err as any);
    }

    return { expiresAt: expires.getTime() };
  }

  /** The stored form of an emailed code, keyed to the account it was sent for. */
  private hashOtp(userId: string, otp: string): string {
    const key = this.config.get<string>('JWT_SECRET') || 'prenup-otp';
    return (
      'hmac:' +
      crypto.createHmac('sha256', key).update(`${userId}:${otp}`).digest('hex')
    );
  }

  private otpMatches(userId: string, stored: string, given: string): boolean {
    // Codes sent before they were hashed are stored as the digits; they
    // expire within minutes of this change.
    const expected = stored.startsWith('hmac:') ? this.hashOtp(userId, given) : given;
    const a = Buffer.from(stored);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  async verifyRegistrationOtp(email: string, otp: string, ip?: string): Promise<any> {
    const normalizedEmail = email?.toLowerCase?.();

    if (!normalizedEmail) throw new BadRequestException('Email required');

    const user = await this.usersService.findByEmail(normalizedEmail);
    if (!user?.emailVerificationOtp) {
      throw new BadRequestException(AuthService.OTP_REFUSED);
    }
    const userId = user._id.toString();

    // Every try is counted before the code is compared, so guessing stops
    // after MAX_OTP_TRIES; a new code (resend) starts the count again.
    if (!(await this.usersService.countOtpTry(userId, AuthService.MAX_OTP_TRIES))) {
      throw new BadRequestException(AuthService.OTP_REFUSED);
    }
    if (!this.otpMatches(userId, user.emailVerificationOtp, String(otp ?? ''))) {
      throw new BadRequestException(AuthService.OTP_REFUSED);
    }
    if (
      !user.emailVerificationOtpExpires ||
      user.emailVerificationOtpExpires < new Date()
    ) {
      throw new BadRequestException('This code has expired. Please request a new one.');
    }

    await this.usersService.markEmailVerified(user._id.toString());
    await this.usersService.clearEmailVerificationOtp(user._id.toString());
    // On the case trail too, when the client is already on a case.
    void this.casesService.recordEmailVerified(user._id.toString());

    // Capture login location after first successful verification (fire-and-forget)
    void this.locationService.capture(user._id.toString(), ip, 'login');

    const freshUser = await this.usersService.findById(user._id.toString());

    return this.signUser(freshUser);
  }

  async resendRegistrationOtp(email: string) {
    const normalizedEmail = email?.toLowerCase?.();
    if (!normalizedEmail) return;

    const user = await this.usersService.findByEmail(normalizedEmail);
    if (!user) return;

    if (user.emailVerified) {
      return;
    }

    // Cooldown: ignore resend if the current OTP was issued under 60s ago.
    // Works for expired OTPs too (they were issued long ago).
    const expiryMs =
      Number(this.config.get('OTP_EXPIRY_MINUTES') || 10) * 60 * 1000;
    const issuedAt = user.emailVerificationOtpExpires
      ? user.emailVerificationOtpExpires.getTime() - expiryMs
      : 0;
    if (Date.now() - issuedAt < AuthService.RESEND_COOLDOWN_MS) {
      throw new BadRequestException(
        'Please wait a minute before requesting another code',
      );
    }

    await this.generateAndSendVerificationOtp(user);
  }

  async validateUser(email: string, password: string) {
    const user = await this.usersService.findByEmail(email?.trim());

    // Always run a bcrypt compare so a missing user and a wrong password take
    // about the same time (prevents email enumeration by timing)
    const ok = await this.usersService.comparePassword(
      password,
      user?.passwordHash || AuthService.DUMMY_HASH,
    );
    if (!user || !ok) return null;
    return user;
  }

  /**
   * Starts the "forgot password" flow. Always resolves silently for unknown
   * or recently-mailed addresses so the response cannot be used to probe
   * which emails exist.
   */
  async requestPasswordReset(email: string) {
    const normalizedEmail = email?.trim().toLowerCase();
    if (!normalizedEmail) return;

    const user = await this.usersService.findByEmail(normalizedEmail);
    if (!user) {
      // do not leak
      return;
    }

    // Throttle: if a still-valid link was issued less than a minute ago,
    // don't mail another one (and don't tell the caller either).
    const expiryHours = Number(
      this.config.get('RESET_TOKEN_EXPIRY_HOURS') || 2,
    );
    const expiryMs = expiryHours * 3600 * 1000;
    const issuedAt = user.resetPasswordExpires
      ? user.resetPasswordExpires.getTime() - expiryMs
      : 0;
    // A link that outlives the standard window (an admin's welcome link) looks
    // as if it was issued in the future; it must not block a fresh request.
    if (
      user.resetPasswordToken &&
      issuedAt <= Date.now() &&
      Date.now() - issuedAt < AuthService.RESEND_COOLDOWN_MS
    ) {
      return;
    }

    const token = crypto.randomBytes(32).toString('hex');
    const expires = new Date(Date.now() + expiryMs);

    // Only the digest is stored: a leaked database dump cannot be used to
    // reset anyone's password.
    await this.usersService.setResetToken(
      user._id.toString(),
      AuthService.hashResetToken(token),
      expires,
    );

    const baseUrl = String(
      this.config.get('APP_BASE_URL') || this.config.get('FRONTEND_URL') || '',
    ).replace(/\/+$/, '');
    const resetUrl = `${baseUrl}/reset-password?token=${token}&email=${encodeURIComponent(user.email)}`;

    try {
      await this.mailService.sendReset(user.email, resetUrl, { expiryHours });
    } catch (err) {
      this.logger.error('Failed to send password reset email', err as any);
    }
  }

  /**
   * A one-time "choose your password" link for an account an admin created.
   * The normal reset page consumes it, and only the digest is stored, as for
   * reset links.
   */
  async createPasswordSetupLink(
    user: { _id: { toString(): string }; email: string },
    expiryHours: number,
  ): Promise<string> {
    const token = crypto.randomBytes(32).toString('hex');
    await this.usersService.setResetToken(
      user._id.toString(),
      AuthService.hashResetToken(token),
      new Date(Date.now() + expiryHours * 3600 * 1000),
    );
    const baseUrl = String(
      this.config.get('APP_BASE_URL') || this.config.get('FRONTEND_URL') || '',
    ).replace(/\/+$/, '');
    return `${baseUrl}/reset-password?token=${token}&email=${encodeURIComponent(user.email)}`;
  }

  /**
   * Checks a reset link without consuming it, so the reset page can show an
   * "expired link" state instead of a form the user cannot submit.
   */
  async validateResetToken(email: string, token: string) {
    const user = await this.findUserByResetToken(email, token);
    return { valid: true, email: user.email };
  }

  async resetPassword(email: string, token: string, newPassword: string) {
    const user = await this.findUserByResetToken(email, token);

    // Reusing the old password would leave the account on a credential the
    // user just asked to replace.
    const sameAsOld = await this.usersService.comparePassword(
      newPassword,
      user.passwordHash || AuthService.DUMMY_HASH,
    );
    if (sameAsOld) {
      throw new BadRequestException(
        'Choose a password you have not used before',
      );
    }

    const hash = await this.usersService.hashPassword(newPassword);
    // Also clears the reset token, so the link is single-use.
    await this.usersService.updatePassword(user._id.toString(), hash);

    // A verified password implies a reachable inbox: an account that was
    // stuck unverified can sign in once the reset completes.
    if (!user.emailVerified) {
      await this.usersService.markEmailVerified(user._id.toString());
    }

    try {
      await this.mailService.sendPasswordChanged(user.email);
    } catch (err) {
      this.logger.error('Failed to send password-changed email', err as any);
    }

    // For the Security & Access log.
    return user;
  }

  /**
   * Resolves the user behind a reset link, rejecting unknown emails, wrong
   * tokens and expired tokens with the same generic message.
   */
  private async findUserByResetToken(email: string, token: string) {
    const normalizedEmail = email?.trim().toLowerCase();
    const trimmedToken = token?.trim();
    const invalid = new BadRequestException(
      'This password reset link is invalid or has expired',
    );

    if (!normalizedEmail || !trimmedToken) throw invalid;

    const user = await this.usersService.findByEmail(normalizedEmail);
    if (!user?.resetPasswordToken) throw invalid;

    const expected = Buffer.from(user.resetPasswordToken);
    const actual = Buffer.from(AuthService.hashResetToken(trimmedToken));
    if (
      expected.length !== actual.length ||
      !crypto.timingSafeEqual(expected, actual)
    ) {
      throw invalid;
    }

    if (
      !user.resetPasswordExpires ||
      user.resetPasswordExpires.getTime() < Date.now()
    ) {
      throw invalid;
    }

    return user;
  }

  private static hashResetToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  /**
   * The case keeps only a hash of the emailed invite token ("sha256:..."). An
   * invite sent before that change holds the token itself until it expires.
   */
  private static inviteTokenMatches(stored: string | null | undefined, given: unknown): boolean {
    if (!stored || typeof given !== 'string' || !given) return false;
    const expected = stored.startsWith('sha256:')
      ? `sha256:${PartnerInviteService.hashToken(given)}`
      : given;
    const a = Buffer.from(stored);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  async acceptInvite(
    caseId: string,
    token: string,
    password: string,
    profile: {
      firstName?: string;
      middleName?: string;
      lastName?: string;
      email?: string;
      phone?: string;
    } = {},
    ip?: string,
  ) {
    const caseDoc = await this.casesService.findById(caseId);
    if (!caseDoc) {
      throw new BadRequestException(
        'Invalid case or invite',
      );

    }

    // One partner per case. Checked before the token, because accepting clears
    // the token: a repeat submit or a reused link would otherwise be told
    // "Invalid token" for an invitation that in fact worked.
    if (caseDoc.invitedUser) {
      throw new BadRequestException(
        'This invitation has already been accepted. Please sign in.',
      );
    }

    // The case stores only a hash of the emailed token.
    if (!AuthService.inviteTokenMatches(caseDoc.inviteToken, token)) {
      throw new BadRequestException(
        'Invalid token',
      );

    }

    if (
      !caseDoc.inviteTokenExpires ||
      caseDoc.inviteTokenExpires < new Date()
    ) {
      throw new BadRequestException(
        'Invite expired',
      );
    }


    const partner =

      caseDoc.partnerInviteDetails;

    if (!partner?.email) {
      throw new BadRequestException(
        'Partner invitation details not found',

      );
    }

    // The partner may register with their own email/name/phone. If the email
    // differs from the one invited, it is unverified until they confirm an OTP.
    const invitedEmail = partner.email.toLowerCase();
    const email = (profile.email?.trim() || invitedEmail).toLowerCase();
    const emailChanged = email !== invitedEmail;
    const existing =
      await this.usersService.findByEmail(
        email,
      );

    // They already have an account: sign in and accept instead of registering
    // a duplicate (or being asked to delete the account).
    if (existing) {
      throw new BadRequestException({
        code: 'ACCOUNT_EXISTS',
        message:
          'An account with this email already exists. Please sign in to accept the invitation.',
      });
    }

    const firstName = profile.firstName?.trim() || partner.firstName;
    const lastName = profile.lastName?.trim() || partner.lastName;
    // An explicit (even empty) middle name from the form wins over the invite.
    const middleName =
      profile.middleName !== undefined
        ? profile.middleName.trim() || null
        : partner.middleName?.trim() || null;
    const fullName = [
      firstName,
      middleName,
      lastName,
    ]
      .filter(Boolean)

      .join(' ')
      .trim();

    const passwordHash =
      await this.usersService.hashPassword(
        password,
      );

    let user;

    try {

      user =
        await this.usersService.create({
          email,
          passwordHash,
          firstName,
          middleName,
          lastName,
          phone: profile.phone?.trim() || partner.mobileNumber || null,
          role: 'end_user',
          // Provisional until the case is paid; whoever pays is Partner 1.
          endUserType: 'user2',
          invitedBy: caseDoc.owner,
          inviteCaseId: caseDoc._id,
          acceptedTerms: true,
          emailVerified: !emailChanged,
        } as any);
    } catch (err) {
      this.logger?.error?.(
        'User creation failed in acceptInvite',
        err as any,
      );

      throw new BadRequestException(
        'Failed to create invited user',
      );
    }

    const createdId =
      user && (user as any)._id
        ? (user as any)._id.toString()
        : user && (user as any).id
          ? (user as any).id.toString()

          : null;

    if (!createdId) {
      this.logger?.error?.(
        'Created user missing _id or id',
        { user },
      );

      throw new BadRequestException(
        'User creation did not return id',
      );
    }

    // Claims the case's single partner slot. If someone else got there first
    // the new account is withdrawn rather than left dangling.
    try {
      await this.casesService.attachInvitedUser(
        caseId,
        createdId,
      );
    } catch (err) {
      await this.userModel.deleteOne({ _id: user._id });
      throw err;
    }

    await this.userModel.updateOne(
      { _id: caseDoc.owner },
      {

        $set: {
          invitedUser: user._id,
        },

      },
    );

    // Track who actually registered (compared with what the inviter typed).
    await this.partnerInviteService.markAccepted(caseId, user as any);

    // Different email: it must be verified before the partner can sign in.
    if (emailChanged) {
      await this.generateAndSendVerificationOtp(user);
      return {
        success: true,
        requiresEmailVerification: true,
        email,
      };
    }

    // Same email as invited: the invitation link proved it, so there is no
    // code to send. They get the welcome email instead (EM-003). Their
    // password is never put in an email.
    try {
      const inviter = await this.userModel
        .findById(caseDoc.owner)
        .select('firstName lastName')
        .lean()
        .exec();
      await this.mailService.sendPartnerWelcome(email, {
        firstName,
        inviterName:
          [(inviter as any)?.firstName, (inviter as any)?.lastName].filter(Boolean).join(' ').trim() || null,
      });
    } catch (err) {
      this.logger.error('Failed to send the partner welcome email', err as any);
    }

    // Capture registration location for the invited partner (fire-and-forget)
    void this.locationService.capture(createdId, ip, 'registration');

    return this.signUser(user);
  }

  async getUserProfile(id: string): Promise<User> {
    const user = await this.usersService.findById(id);
    if (!user) {
      throw new NotFoundException('User not found');
    }

    return user;
  }

  // The case owner removes their own partner. The partner's account is kept
  // (only the link is cut), so they can be invited again.
  async deletePartner(currentUserId: string): Promise<{ message: string }> {
    const user = await this.userModel.findById(currentUserId);

    if (!user) {
      throw new NotFoundException('User not found');
    }

    if (!user.invitedUser || !user.inviteCaseId) {
      throw new BadRequestException('No partner linked to this user');
    }

    return this.casesService.removePartner(user.inviteCaseId.toString(), {
      id: currentUserId,
      role: user.role,
    });
  }

  //
  // Utilities
  //


  /**
   * The account a session token belongs to, even after it has expired (the
   * signature is still checked). Only for recording a logout, never for
   * access.
   */
  async sessionOwner(token?: string | null) {
    if (!token) return null;
    try {
      const payload: any = this.jwtService.verify(token, { ignoreExpiration: true });
      return payload?.id ? await this.usersService.findById(String(payload.id)) : null;
    } catch {
      return null;
    }
  }

  signUser(user: any): any {
    const payload = { id: user._id.toString(), role: user.role };
    const token = this.jwtService.sign(payload);

    const decoded: any = this.jwtService.decode(token);
    const expiresAt = decoded?.exp
      ? decoded.exp * 1000
      : Date.now() + 7 * 24 * 60 * 60 * 1000;

    return {
      token,
      expiresAt,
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
        invitedBy: user.invitedBy,
        invitedUser: user.invitedUser,
        endUserType: user.endUserType,
        acceptedTerms: !!user?.acceptedTerms,
        marketingConsent: !!user?.marketingConsent,
        paymentDone: !!(user as any)?.paymentDone,
      },
    };
  }

  async updateUserProfile(id: string, updateDto: UpdateUserDto): Promise<User> {
    const findUser = await this.usersService.findById(id);

    if (!findUser) {
      throw new NotFoundException('User not found');
    }

    const updates: Promise<any>[] = [];

    // update current user
    updates.push(
      this.userModel.findByIdAndUpdate(
        findUser._id,
        {
          $set: {
            firstName: updateDto.firstName,
            middleName: updateDto.middleName,
            lastName: updateDto.lastName,
            suffix: updateDto.suffix,
            email: updateDto.email,
            dateOfBirth: updateDto.dateOfBirth,
          },
        },
        { new: true, runValidators: true },
      ),
    );

    // update partner if exists
    if (findUser.invitedUser) {
      updates.push(
        this.userModel.findByIdAndUpdate(
          findUser.invitedUser,
          {
            $set: {
              firstName: updateDto.fianceFirstName,
              middleName: updateDto.fianceMiddleName,
              lastName: updateDto.fianceLastName,
              suffix: updateDto.fianceSuffix,
              email: updateDto.fianceEmail,
              dateOfBirth: updateDto.fianceDateOfBirth,
            },
          },
          { new: true, runValidators: true },
        ),
      );
    }

    const [updatedUser] = await Promise.all(updates);

    return updatedUser;
  }

  private generateNumericOtp(length = 6): string {
    const min = Math.pow(10, length - 1);
    const max = Math.pow(10, length) - 1;
    // crypto.randomInt, not Math.random: the code must not be predictable.
    const n = crypto.randomInt(min, max + 1);
    return n.toString();
  }
}
