import { ConflictException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, mongo } from 'mongoose';
import { createReadStream, createWriteStream } from 'fs';
import * as fs from 'fs/promises';
import * as path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { createGunzip, createGzip } from 'zlib';
import { BACKUP_SCHEDULES, BackupSchedule, BackupSettingsDto, MAX_BACKUPS_KEPT } from './backup-settings.dto';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MB = 1024 * 1024;

const IN_PROGRESS = '.in-progress';
const MANIFEST = 'manifest.json';
const SETTINGS = 'settings.json';
// The time first, so the names sort oldest to newest.
export const BACKUP_NAME = /^backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z$/;

// Never fill the disk the API runs on.
const MIN_FREE_BYTES = 500 * MB;

export type BackupTrigger = 'manual' | 'scheduled';

export interface BackupManifest {
  name: string;
  database: string;
  startedAt: string;
  finishedAt: string;
  trigger: BackupTrigger;
  startedBy: string | null;
  collections: number;
  documents: number;
  bytes: number;
  /** Far fewer records than the backup before it, so no old one was removed. */
  shrunk: boolean;
}

/**
 * Backups of the whole database, made by the API itself: from Admin ->
 * Backups, and on a schedule. Each is a folder in the format `mongodump
 * --gzip` writes, so MongoDB's own `mongorestore` reads it. How to restore:
 * docs/BACKUPS.md.
 *
 * An admin sets on that page how often they run (weekly: Sunday 02:00 UTC,
 * daily: 02:00 UTC, or off) and how many are kept. Until then: weekly in
 * production, otherwise off, keeping 4.
 *
 * These settings and the details of each backup are files beside the backups,
 * not in the database: they are needed most when the database is gone, and a
 * copy of production's data must not bring its schedule along.
 */
@Injectable()
export class BackupService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BackupService.name);
  private timer: NodeJS.Timeout | null = null;
  private running: { startedAt: string; trigger: BackupTrigger } | null = null;
  private lastError: { at: string; message: string } | null = null;

  constructor(@InjectConnection() private readonly connection: Connection) {}

  /** backups/ in the app folder; git ignores it and deploys leave it alone. */
  get dir(): string {
    return path.resolve('backups');
  }

  async settings(): Promise<BackupSettingsDto> {
    const defaults: BackupSettingsDto = {
      schedule: process.env.NODE_ENV === 'production' ? 'weekly' : 'off',
      keep: 4,
    };
    let raw: string;
    try {
      raw = await fs.readFile(path.join(this.dir, SETTINGS), 'utf8');
    } catch (err: any) {
      if (err?.code === 'ENOENT') return defaults; // nothing saved yet
      throw err;
    }
    try {
      const s = JSON.parse(raw);
      return {
        schedule: BACKUP_SCHEDULES.includes(s.schedule) ? s.schedule : defaults.schedule,
        keep: Number.isInteger(s.keep) && s.keep >= 1 && s.keep <= MAX_BACKUPS_KEPT ? s.keep : defaults.keep,
      };
    } catch {
      this.logger.warn(`${SETTINGS} is damaged; using the default backup settings`);
      return defaults;
    }
  }

  /** A lower `keep` removes old backups after the next good one, not now. */
  async saveSettings(next: BackupSettingsDto): Promise<BackupSettingsDto> {
    const value = { schedule: next.schedule, keep: next.keep };
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    const file = path.join(this.dir, SETTINGS);
    await fs.writeFile(`${file}.tmp`, JSON.stringify(value, null, 2), { mode: 0o600 });
    await fs.rename(`${file}.tmp`, file);
    return value;
  }

  onModuleInit() {
    // Checked hourly, so a backup missed while the API was down is made when
    // it is back. The first check waits for a new deploy to settle.
    setTimeout(() => void this.runIfDue(), 5 * 60 * 1000).unref();
    this.timer = setInterval(() => void this.runIfDue(), HOUR_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** The most recent time a scheduled backup should have been made. */
  lastSlot(schedule: BackupSchedule, now = new Date()): Date | null {
    if (schedule === 'off') return null;
    const slot = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 2));
    if (schedule === 'weekly') slot.setTime(slot.getTime() - slot.getUTCDay() * DAY_MS);
    if (slot > now) slot.setTime(slot.getTime() - (schedule === 'weekly' ? 7 : 1) * DAY_MS);
    return slot;
  }

  async runIfDue(now = new Date()): Promise<void> {
    try {
      const slot = this.lastSlot((await this.settings()).schedule, now);
      if (!slot || this.running) return;
      const [latest] = await this.list();
      if (latest && new Date(latest.startedAt) >= slot) return;
      await this.start('scheduled', null);
    } catch (err: any) {
      this.logger.error(`Scheduled database backup could not start: ${err?.message || err}`);
    }
  }

  /** What Admin -> Backups shows. */
  async overview() {
    const { schedule, keep } = await this.settings();
    const slot = this.lastSlot(schedule);
    return {
      backups: await this.list(),
      running: this.running,
      lastError: this.lastError,
      keep,
      schedule,
      nextAt: slot
        ? new Date(slot.getTime() + (schedule === 'weekly' ? 7 : 1) * DAY_MS).toISOString()
        : null,
    };
  }

  /** Finished backups, newest first. */
  async list(): Promise<BackupManifest[]> {
    const names = (await fs.readdir(this.dir).catch(() => [] as string[]))
      .filter((n) => BACKUP_NAME.test(n))
      .sort()
      .reverse();
    const out: BackupManifest[] = [];
    for (const name of names) {
      try {
        const raw = await fs.readFile(path.join(this.dir, name, MANIFEST), 'utf8');
        out.push({ ...JSON.parse(raw), name });
      } catch {
        this.logger.warn(`Backup ${name} has no readable ${MANIFEST}; not listed`);
      }
    }
    return out;
  }

  /**
   * Starts a backup and returns at once; overview() says when it is done.
   * `done` settles with the result, or null if it failed.
   */
  async start(trigger: BackupTrigger, startedBy: string | null) {
    if (this.running) throw new ConflictException('A backup is already running');
    const startedAt = new Date();
    this.running = { startedAt: startedAt.toISOString(), trigger };
    const done = this.run(startedAt, trigger, startedBy)
      .then((m) => {
        this.lastError = null;
        this.logger.log(`Database backup ${m.name}: ${m.documents} records, ${m.bytes} bytes`);
        return m;
      })
      .catch((err: any) => {
        const message = err?.message || String(err);
        this.lastError = { at: new Date().toISOString(), message };
        // Recorded for Admin -> Internal Errors as well.
        this.logger.error(`Database backup failed: ${message}`, err?.stack);
        return null;
      })
      .finally(() => {
        this.running = null;
      });
    return { running: this.running, done };
  }

  private async run(startedAt: Date, trigger: BackupTrigger, startedBy: string | null): Promise<BackupManifest> {
    const db = this.connection.db;
    if (!db) throw new Error('The database is not connected');

    const previous = (await this.list())[0];
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    const disk = await fs.statfs(this.dir);
    const free = disk.bavail * disk.bsize;
    if (free < Math.max(MIN_FREE_BYTES, (previous?.bytes ?? 0) * 2)) {
      throw new Error(`Not enough disk space: ${Math.round(free / MB)} MB free`);
    }

    // Made under another name and renamed when complete, so a backup that was
    // cut short is never listed or mistaken for a good one.
    const work = path.join(this.dir, IN_PROGRESS);
    await fs.rm(work, { recursive: true, force: true });
    try {
      const out = path.join(work, db.databaseName);
      await fs.mkdir(out, { recursive: true, mode: 0o700 });

      const collections = (await db.listCollections().toArray()).filter(
        (c) => (c.type ?? 'collection') === 'collection' && !c.name.startsWith('system.'),
      );
      if (!collections.length) throw new Error('The database has no collections');

      let documents = 0;
      let bytes = 0;
      for (const c of collections) {
        const saved = await this.saveCollection(db, c, out);
        documents += saved.documents;
        bytes += saved.bytes;
      }
      if (!documents) throw new Error('The database is empty');

      const name = `backup-${startedAt.toISOString().slice(0, 19).replace(/:/g, '-')}Z`;
      const manifest: BackupManifest = {
        name,
        database: db.databaseName,
        startedAt: startedAt.toISOString(),
        finishedAt: new Date().toISOString(),
        trigger,
        startedBy,
        collections: collections.length,
        documents,
        bytes,
        shrunk: !!previous && documents * 2 < previous.documents,
      };
      await fs.writeFile(path.join(work, MANIFEST), JSON.stringify(manifest, null, 2), { mode: 0o600 });
      await fs.rename(work, path.join(this.dir, name));

      // If most of the data has just gone, the old backups may be the only
      // good copy of it, so this one does not push any of them out.
      if (manifest.shrunk) {
        this.logger.error(
          `Database backup ${name} has ${documents} records; the one before had ${previous.documents}. Old backups were kept.`,
        );
      } else {
        await this.prune();
      }
      return manifest;
    } catch (err) {
      await fs.rm(work, { recursive: true, force: true }).catch(() => undefined);
      throw err;
    }
  }

  private async saveCollection(db: mongo.Db, info: any, out: string) {
    const file = encodeURIComponent(info.name);
    const dataPath = path.join(out, `${file}.bson.gz`);
    const metaPath = path.join(out, `${file}.metadata.json.gz`);

    const indexes = await db.collection(info.name).listIndexes().toArray();
    const metadata = mongo.BSON.EJSON.stringify(
      {
        options: info.options ?? {},
        indexes,
        uuid: info.info?.uuid?.toString('hex')?.replace(/-/g, '') ?? '',
        collectionName: info.name,
        type: 'collection',
      },
      { relaxed: false },
    );
    await pipeline(Readable.from([metadata]), createGzip(), createWriteStream(metaPath, { mode: 0o600 }));

    // The documents exactly as stored, one after another.
    let documents = 0;
    const cursor = db.collection(info.name).find({}, { raw: true });
    await pipeline(
      (async function* () {
        for await (const doc of cursor) {
          documents++;
          yield doc as unknown as Buffer;
        }
      })(),
      createGzip(),
      createWriteStream(dataPath, { mode: 0o600 }),
    );

    const readable = await countDocuments(dataPath);
    if (readable !== documents) {
      throw new Error(`${info.name}: ${documents} records were written but ${readable} can be read back`);
    }
    const [a, b] = await Promise.all([fs.stat(dataPath), fs.stat(metaPath)]);
    return { documents, bytes: a.size + b.size };
  }

  private async prune() {
    const { keep } = await this.settings();
    const names = (await fs.readdir(this.dir)).filter((n) => BACKUP_NAME.test(n)).sort().reverse();
    for (const name of names.slice(keep)) {
      await fs.rm(path.join(this.dir, name), { recursive: true, force: true });
      this.logger.log(`Removed old database backup ${name}`);
    }
  }
}

/** Reads a saved collection back, end to end, and counts its documents. */
async function countDocuments(file: string): Promise<number> {
  let count = 0;
  let left = 0; // bytes of the current document still to come
  let header = Buffer.alloc(0); // a length split across two chunks
  await pipeline(createReadStream(file), createGunzip(), async (source) => {
    for await (const chunk of source as AsyncIterable<Buffer>) {
      let at = 0;
      while (at < chunk.length) {
        if (left === 0) {
          const part = chunk.subarray(at, at + 4 - header.length);
          header = Buffer.concat([header, part]);
          at += part.length;
          if (header.length < 4) break;
          left = header.readInt32LE(0) - 4;
          if (left < 1) throw new Error(`${path.basename(file)} is damaged`);
          header = Buffer.alloc(0);
          count++;
        }
        const step = Math.min(left, chunk.length - at);
        left -= step;
        at += step;
      }
    }
  });
  if (left || header.length) throw new Error(`${path.basename(file)} is cut short`);
  return count;
}
