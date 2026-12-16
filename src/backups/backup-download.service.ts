import {
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import * as fs from 'fs/promises';
import * as path from 'path';
import { Readable } from 'stream';
import { UsersService } from '../users/users.service';
import { BACKUP_NAME, BackupService } from './backup.service';
import { buildZip, ZipTooLargeError } from './zip';

const MAX_WRONG = 5;
const LOCK_MS = 15 * 60 * 1000;

/**
 * A backup as one ZIP. It holds every client's data, so being signed in is
 * not enough: the admin enters their password again for each download, and
 * five wrong ones stop that admin for 15 minutes. Downloads and refusals are
 * recorded by ActivityInterceptor and SecurityExceptionFilter.
 */
@Injectable()
export class BackupDownloadService {
  private readonly wrong = new Map<string, { count: number; since: number }>();

  constructor(
    private readonly backups: BackupService,
    private readonly users: UsersService,
  ) {}

  async open(name: string, user: { id: any; email: string }, password: string) {
    await this.checkPassword(user, password);

    // The name is part of a path on disk: only a real backup's name will do.
    if (!BACKUP_NAME.test(name)) throw new NotFoundException('Backup not found');
    const root = path.join(this.backups.dir, name);
    try {
      const found = await fs.readdir(root, { recursive: true, withFileTypes: true });
      const files = found
        .filter((f) => f.isFile())
        .map((f) => path.join(f.parentPath, f.name))
        .sort()
        .map((file) => ({
          path: file,
          name: [name, ...path.relative(root, file).split(path.sep)].join('/'),
        }));
      const { length, bytes } = await buildZip(files, (await fs.stat(root)).mtime);
      return { length, stream: Readable.from(bytes, { objectMode: false }) };
    } catch (err: any) {
      if (err instanceof ZipTooLargeError) {
        throw new PayloadTooLargeException('This backup is too large to download here. Copy it from the server instead.');
      }
      // Removed by a newer backup since the page was loaded.
      if (err?.code === 'ENOENT') throw new NotFoundException('This backup is no longer on the server');
      throw err;
    }
  }

  private async checkPassword(user: { id: any; email: string }, password: string) {
    const key = String(user.id);
    let tries = this.wrong.get(key);
    if (!tries || Date.now() - tries.since > LOCK_MS) tries = { count: 0, since: Date.now() };
    if (tries.count >= MAX_WRONG) {
      throw new HttpException('Too many wrong passwords. Try again in 15 minutes.', HttpStatus.TOO_MANY_REQUESTS);
    }
    // Counted before the check, so requests sent at once cannot get extra tries.
    tries.count++;
    tries.since = Date.now();
    this.wrong.set(key, tries);

    const account = await this.users.findByEmail(user.email);
    const ok =
      !!account &&
      String(account._id) === key &&
      (await this.users.comparePassword(password, account.passwordHash));
    if (!ok) throw new ForbiddenException('Incorrect password');
    this.wrong.delete(key);
  }
}
