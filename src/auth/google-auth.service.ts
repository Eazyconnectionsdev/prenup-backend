// "Continue with Google" for clients (POST /auth/google).
//
// The browser gets an ID token from Google Identity Services and sends it
// here; this checks it with Google's public keys (signature, audience =
// GOOGLE_CLIENT_ID, expiry, issuer) and then signs the person in, or, from
// the register page, creates their account. No Google client secret is
// needed and nothing is stored apart from the Google account id.
//
// Rules:
//  - Clients only. Staff (admin, case manager, lawyer) keep email + password.
//  - An existing client account with the same email is linked on first use:
//    Google has just proved this person owns the address.
//  - If that account's email was never verified, its password is replaced
//    with a random one: whoever chose it never proved they own the address,
//    so it must not keep working. The owner can set a new one with "Forgot
//    password".
//  - A new account needs the Terms accepted (ticked on the register page).

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import crypto from 'crypto';
import { OAuth2Client, type TokenPayload } from 'google-auth-library';
import { User, UserDocument } from '../users/schemas/user.schema';
import { UsersService } from '../users/users.service';
import { MailService } from '../mail/mail.service';
import { LocationService } from '../common/location.service';

export type GoogleAuthMode = 'signin' | 'signup';

export type GoogleIdentity = { sub: string; email: string; firstName: string | null; lastName: string | null };

// Shown on the login page, which offers a link to the register page.
export const GOOGLE_NO_ACCOUNT_MESSAGE = 'No account uses this Google email yet. Create an account first.';

const clip = (s: string | null | undefined, n: number) => {
  const t = (s ?? '').trim();
  return t ? t.slice(0, n) : null;
};

@Injectable()
export class GoogleAuthService {
  private readonly logger = new Logger(GoogleAuthService.name);
  private readonly client = new OAuth2Client();

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly usersService: UsersService,
    private readonly mailService: MailService,
    private readonly locationService: LocationService,
  ) {}

  /** OAuth client ids whose tokens are accepted (comma-separated env var). */
  private clientIds(): string[] {
    return (process.env.GOOGLE_CLIENT_ID || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  /** Check the ID token with Google's keys and return who it is. */
  async verify(credential: string): Promise<GoogleIdentity> {
    const audience = this.clientIds();
    if (!audience.length) throw new ServiceUnavailableException('Google sign-in is not set up yet.');

    let payload: TokenPayload | undefined;
    try {
      payload = (await this.client.verifyIdToken({ idToken: credential, audience })).getPayload();
    } catch {
      throw new UnauthorizedException('Google sign-in failed. Please try again.');
    }
    if (!payload?.sub || !payload.email) {
      throw new UnauthorizedException('Google did not share an email address. Please try again.');
    }
    if (payload.email_verified !== true) {
      throw new UnauthorizedException('Your Google email address is not verified with Google.');
    }

    // Names: Google's given/family name, else the display name split once.
    let firstName = clip(payload.given_name, 50);
    let lastName = clip(payload.family_name, 50);
    if (!firstName && payload.name) {
      const [first, ...rest] = payload.name.trim().split(/\s+/);
      firstName = clip(first, 50);
      lastName = lastName ?? clip(rest.join(' '), 50);
    }
    return { sub: payload.sub, email: payload.email.trim().toLowerCase(), firstName, lastName };
  }

  /** A bcrypt hash of a random secret: a password nobody knows. */
  private async unusablePasswordHash() {
    return this.usersService.hashPassword(crypto.randomBytes(32).toString('hex'));
  }

  /**
   * Sign in (or, with mode "signup", register) the person behind a verified
   * Google identity. Returns the account to start a session for.
   */
  async authenticate(
    g: GoogleIdentity,
    input: { mode: GoogleAuthMode; acceptedTerms?: boolean; marketingConsent?: boolean },
    ip?: string,
  ): Promise<{ user: UserDocument; isNewUser: boolean; linked: boolean }> {
    const existing =
      (await this.userModel.findOne({ googleId: g.sub }).select('+googleId')) ??
      (await this.userModel.findOne({ email: g.email }).select('+googleId'));

    if (existing) return this.signInExisting(existing, g);

    if (input.mode !== 'signup') throw new NotFoundException(GOOGLE_NO_ACCOUNT_MESSAGE);
    if (input.acceptedTerms !== true) {
      throw new BadRequestException('You must accept the Terms & Conditions and Privacy Policy');
    }

    let user: UserDocument;
    try {
      user = await this.usersService.create({
        email: g.email,
        passwordHash: await this.unusablePasswordHash(),
        firstName: g.firstName,
        lastName: g.lastName,
        // Public signup: always a client, provisional Partner 1 label (see
        // AuthService.registerAndSendOtp).
        role: 'end_user',
        endUserType: 'user1',
        marketingConsent: !!input.marketingConsent,
        acceptedTerms: true,
        // Google has verified the address: no email code needed.
        emailVerified: true,
        googleId: g.sub,
      } as any);
    } catch (err: any) {
      // Two clicks at once: the other request created it first.
      const raced = await this.userModel.findOne({ email: g.email }).select('+googleId');
      if (raced) return this.signInExisting(raced, g);
      throw err;
    }

    void this.locationService.capture(String(user._id), ip, 'registration');
    void this.mailService
      .sendGoogleWelcome(user.email, { firstName: user.firstName })
      .catch((err) => this.logger.error('Failed to send the Google sign-up welcome email', err as any));

    return { user, isNewUser: true, linked: true };
  }

  private async signInExisting(user: UserDocument, g: GoogleIdentity) {
    if (user.role !== 'end_user') {
      throw new ForbiddenException('Staff accounts sign in with email and password.');
    }
    if ((user as any).active === false) {
      throw new UnauthorizedException('This account has been deactivated. Please contact support.');
    }
    if (user.googleId && user.googleId !== g.sub) {
      throw new UnauthorizedException('This account is linked to a different Google account.');
    }

    const set: Record<string, unknown> = {};
    if (!user.googleId) set.googleId = g.sub;
    if (!(user as any).emailVerified) {
      set.emailVerified = true;
      set.passwordHash = await this.unusablePasswordHash();
      set.emailVerificationOtp = null;
      set.emailVerificationOtpExpires = null;
    }
    if (Object.keys(set).length) await this.userModel.updateOne({ _id: user._id }, { $set: set });

    const fresh = await this.usersService.findById(String(user._id));
    return { user: fresh ?? user, isNewUser: false, linked: !!set.googleId };
  }
}
