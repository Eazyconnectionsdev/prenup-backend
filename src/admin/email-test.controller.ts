// src/admin/email-test.controller.ts
// Admin email test page: preview every email the platform sends, with sample
// data, and send any of them to an address to see it in a real inbox.

import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpException,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as path from 'path';
import { JwtAuthGuard } from '../common/jwt-auth.guard';
import { MailService } from '../mail/mail.service';
import { EMAIL_CATALOG, findCatalogEmail } from '../mail/email-catalog';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Test sends an admin may make in a minute. */
const SENDS_PER_MINUTE = 20;
const LOGO_CID = 'cid:company-logo@letsprenup';

@UseGuards(JwtAuthGuard)
@Controller('admin/email-tests')
export class EmailTestController {
  private readonly recentSends = new Map<string, number[]>();
  private logoDataUri: string | null | undefined;

  constructor(
    private readonly mail: MailService,
    private readonly config: ConfigService,
  ) {}

  private ensureAdmin(req: any) {
    const role = req?.user?.role;
    if (role !== 'admin' && role !== 'superadmin') throw new ForbiddenException('Admin only');
    return req.user;
  }

  private base(): string {
    return String(this.config.get('APP_BASE_URL') || this.config.get('FRONTEND_URL') || '').replace(/\/+$/, '');
  }

  /** The logo the emails attach, inlined so the preview shows it too. */
  private logo(): string | null {
    if (this.logoDataUri !== undefined) return this.logoDataUri;
    const file = [
      path.join(__dirname, '../mail/assets/logo-heart.png'),
      path.join(process.cwd(), 'src/mail/assets/logo-heart.png'),
      path.join(process.cwd(), 'dist/mail/assets/logo-heart.png'),
    ].find((p) => fs.existsSync(p));
    this.logoDataUri = file ? `data:image/png;base64,${fs.readFileSync(file).toString('base64')}` : null;
    return this.logoDataUri;
  }

  @Get()
  list(@Req() req: any) {
    this.ensureAdmin(req);
    return EMAIL_CATALOG.map(({ key, group, name, when }) => ({ key, group, name, when }));
  }

  @Get(':key')
  preview(@Req() req: any, @Param('key') key: string) {
    const user = this.ensureAdmin(req);
    const entry = findCatalogEmail(key);
    if (!entry) throw new NotFoundException('No such email');
    const mail = entry.build({ base: this.base(), to: user.email || 'you@example.com' });
    const logo = this.logo();
    const html = mail.html && logo ? mail.html.split(LOGO_CID).join(logo) : mail.html;
    return { key, subject: mail.subject, html: html ?? null, text: mail.text ?? null };
  }

  @Post(':key/send')
  async send(@Req() req: any, @Param('key') key: string, @Body() body: { to?: string }) {
    const user = this.ensureAdmin(req);
    const entry = findCatalogEmail(key);
    if (!entry) throw new NotFoundException('No such email');
    const to = String(body?.to ?? '').trim();
    if (!EMAIL_RE.test(to) || to.length > 254) throw new BadRequestException('Enter a valid email address.');

    const who = String(user._id ?? user.id ?? user.email ?? 'admin');
    const now = Date.now();
    const recent = (this.recentSends.get(who) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= SENDS_PER_MINUTE) {
      throw new HttpException('Too many test emails. Wait a minute and try again.', HttpStatus.TOO_MANY_REQUESTS);
    }
    recent.push(now);
    this.recentSends.set(who, recent);

    const mail = entry.build({ base: this.base(), to });
    try {
      await this.mail.sendTestEmail(to, mail);
    } catch (err: any) {
      throw new HttpException(`The email could not be sent: ${err?.message ?? 'unknown error'}`, HttpStatus.BAD_GATEWAY);
    }
    return { sent: true, to, subject: `[TEST] ${mail.subject}` };
  }
}
