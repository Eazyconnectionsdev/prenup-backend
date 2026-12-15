import {
  BadRequestException,
  HttpException,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { RequestContext, userDisplayName } from '../common/request-context';
import { escapeRegex, resolveRange } from '../reports/report-filters';
import { ErrorSink, SinkError } from './error-sink';
import {
  clip,
  fingerprint,
  normalizeMessage,
  normalizePath,
  stripQuery,
  topFrame,
} from './error-normalize';
import {
  ERROR_KINDS,
  ERROR_SOURCES,
  ERROR_STATUSES,
  ErrorKind,
  ErrorLog,
  ErrorLogDocument,
  ErrorOccurrence,
  ErrorSource,
  ErrorStatus,
  MAX_OCCURRENCES,
} from './schemas/error-log.schema';
import { ClientErrorReportDto } from './dto/error-log.dto';

const MESSAGE_MAX = 2000;
const STACK_MAX = 12000;
const COMPONENT_STACK_MAX = 6000;

// Browser reports come from an open endpoint, so they are capped: per address
// and overall, per minute. Reports over the cap are dropped, not refused.
const CLIENT_PER_IP_PER_MIN = Number(process.env.ERROR_REPORTS_PER_IP_PER_MIN) || 30;
const CLIENT_GLOBAL_PER_MIN = Number(process.env.ERROR_REPORTS_GLOBAL_PER_MIN) || 600;

type Group = {
  fingerprint: string;
  source: ErrorSource;
  kind: ErrorKind;
  name: string | null;
  message: string;
  module: string | null;
  method?: string | null;
  route?: string | null;
  statusCode?: number | null;
  stack?: string | null;
  componentStack?: string | null;
};

type Who = {
  userId?: unknown;
  userName?: string | null;
  email?: string | null;
  role?: string | null;
};

const toObjectId = (v: unknown) =>
  v && Types.ObjectId.isValid(String(v)) ? new Types.ObjectId(String(v)) : null;

function errorName(err: any): string | null {
  if (!err || typeof err !== 'object') return null;
  const n = err.name || err.constructor?.name;
  return n && n !== 'Object' ? String(n) : null;
}

@Injectable()
export class ErrorLogService implements OnModuleInit, OnModuleDestroy {
  private readonly perIp = new Map<string, { start: number; n: number }>();
  private global = { start: 0, n: 0 };

  constructor(
    @InjectModel(ErrorLog.name)
    private readonly model: Model<ErrorLogDocument>,
  ) {}

  // Errors the logger and process handlers see are stored from here on.
  onModuleInit() {
    ErrorSink.set((e) => void this.captureSinkError(e));
  }

  onModuleDestroy() {
    ErrorSink.set(null);
  }

  // ── Capture ──

  /** An API request that ended in a 5xx. Called by the global exception filter. */
  async captureRequestError(exception: unknown, req: any, status: number) {
    const err = exception as any;
    let message: string;
    if (exception instanceof HttpException) {
      const body = exception.getResponse() as any;
      const m = typeof body === 'string' ? body : body?.message ?? exception.message;
      message = Array.isArray(m) ? m.join('; ') : String(m ?? '');
    } else {
      message = err?.message ?? String(exception);
    }
    if (err?.code !== undefined && !message.includes(String(err.code))) {
      message = `${message} (code ${err.code})`;
    }

    let stack: string | null = err?.stack ?? null;
    // A wrapped cause (new InternalServerErrorException(msg, { cause })) is
    // usually the part that explains the failure.
    if (err?.cause) {
      const c = err.cause;
      stack = `${stack ?? ''}\nCaused by: ${c?.stack ?? c?.message ?? String(c)}`.trim();
    }

    const method = String(req?.method || '').toUpperCase() || null;
    const path = stripQuery(req?.originalUrl || req?.url);
    // The route pattern Express matched (/api/case-manager/:id) groups every
    // call to the same handler, whatever value was in the path. Falls back
    // to guessing the ids when no route matched.
    const pattern = typeof req?.route?.path === 'string' ? req.route.path : null;
    const route = normalizePath(pattern ?? path);
    const name = errorName(err) ?? 'Error';
    const user = req?.user;

    await this.store(
      {
        fingerprint: fingerprint(['BACKEND', 'REQUEST', method, route, status, name, normalizeMessage(message)]),
        source: 'BACKEND',
        kind: 'REQUEST',
        name,
        message: message || `HTTP ${status}`,
        module: [method, route].filter(Boolean).join(' ') || null,
        method,
        route,
        statusCode: status,
        stack,
      },
      {
        path,
        statusCode: status,
        ...this.who(user),
      },
    );
  }

  /** Errors from the application logger and the process-level handlers. */
  async captureSinkError(e: SinkError) {
    const ctx = RequestContext.get();
    const message = e.message || '(no message)';
    await this.store(
      {
        fingerprint: fingerprint([
          'BACKEND',
          e.kind,
          e.module,
          e.kind === 'PROCESS' ? e.name : null,
          normalizeMessage(message),
          e.kind === 'PROCESS' ? topFrame(e.stack) : null,
        ]),
        source: 'BACKEND',
        kind: e.kind,
        name: e.name ?? null,
        message,
        module: e.module,
        method: ctx?.method ?? null,
        route: normalizePath(ctx?.path),
        stack: e.stack ?? null,
      },
      {
        path: stripQuery(ctx?.path),
        ...(ctx?.user
          ? {
              userId: ctx.user.id,
              userName: ctx.user.name ?? null,
              email: ctx.user.email ?? null,
              role: ctx.user.role ?? null,
            }
          : {}),
      },
    );
  }

  /**
   * A report sent by the browser (or the Next.js server). Returns whether it
   * was accepted; the write itself happens in the background.
   */
  captureClientReport(dto: ClientErrorReportDto, req: any): { accepted: boolean } {
    const ctx = RequestContext.get();
    const ip = ctx?.ip ?? req?.ip ?? 'unknown';
    if (!this.allowClientReport(ip)) return { accepted: false };

    const kind = dto.kind;
    const message = clip(dto.message, MESSAGE_MAX) || '(no message)';
    const name = clip(dto.name, 120);
    const path = stripQuery(dto.path);
    const pageRoute = normalizePath(path);

    let method: string | null = null;
    let route: string | null = pageRoute;
    let module: string | null = pageRoute;
    let fp: string;

    if (kind === 'NETWORK') {
      method = clip(dto.apiMethod, 10)?.toUpperCase() ?? null;
      route = normalizePath(dto.apiPath);
      module = [method, route].filter(Boolean).join(' ') || null;
      fp = fingerprint(['FRONTEND', kind, method, route, clip(dto.code, 60), normalizeMessage(message)]);
    } else {
      fp = fingerprint(['FRONTEND', kind, name, normalizeMessage(message), topFrame(dto.stack)]);
    }

    const serverSide = kind === 'SERVER_RENDER';
    void this.store(
      {
        fingerprint: fp,
        source: 'FRONTEND',
        kind,
        name,
        message,
        module,
        method,
        route,
        stack: clip(dto.stack, STACK_MAX),
        componentStack: clip(dto.componentStack, COMPONENT_STACK_MAX),
      },
      {
        path,
        digest: clip(dto.digest, 100),
        // A Next.js server report arrives from the web server, not the
        // visitor's browser: its address would only be misleading.
        ipAddress: serverSide ? null : ip,
        userAgent: clip(serverSide ? dto.userAgent : ctx?.userAgent ?? req?.headers?.['user-agent'], 400),
        message,
        ...this.who(req?.user),
      },
    );
    return { accepted: true };
  }

  private who(user: any): Who {
    if (!user) return {};
    return {
      userId: user.id ?? user._id,
      userName: user.name ?? (userDisplayName(user) || null),
      email: user.email ?? null,
      role: user.role ?? null,
    };
  }

  private allowClientReport(ip: string): boolean {
    const now = Date.now();
    if (now - this.global.start > 60_000) this.global = { start: now, n: 0 };
    if (++this.global.n > CLIENT_GLOBAL_PER_MIN) return false;

    let w = this.perIp.get(ip);
    if (!w || now - w.start > 60_000) {
      w = { start: now, n: 0 };
      this.perIp.set(ip, w);
    }
    if (this.perIp.size > 10_000) {
      for (const [k, v] of this.perIp) if (now - v.start > 60_000) this.perIp.delete(k);
    }
    return ++w.n <= CLIENT_PER_IP_PER_MIN;
  }

  /**
   * Add one occurrence to its error, creating the error the first time. A
   * resolved error that happens again is reopened.
   */
  private async store(g: Group, occ: Partial<Omit<ErrorOccurrence, 'userId' | 'at'>> & { userId?: unknown }) {
    const ctx = RequestContext.get();
    const now = new Date();
    const occurrence = {
      at: now,
      message: clip(occ.message ?? g.message, MESSAGE_MAX),
      userId: toObjectId(occ.userId),
      userName: occ.userName ?? null,
      email: occ.email ? String(occ.email).toLowerCase() : null,
      role: occ.role ?? null,
      ipAddress: occ.ipAddress !== undefined ? occ.ipAddress : (ctx?.ip ?? null),
      userAgent: occ.userAgent !== undefined ? occ.userAgent : clip(ctx?.userAgent, 400),
      path: occ.path ?? null,
      statusCode: occ.statusCode ?? null,
      digest: occ.digest ?? null,
    };

    const set: Record<string, unknown> = {
      lastSeenAt: now,
      message: clip(g.message, MESSAGE_MAX),
      module: clip(g.module, 300),
    };
    // Keep the last useful trace: a later occurrence without one does not wipe it.
    if (g.stack) set.stack = clip(g.stack, STACK_MAX);
    if (g.componentStack) set.componentStack = clip(g.componentStack, COMPONENT_STACK_MAX);
    if (g.statusCode) set.statusCode = g.statusCode;

    const update = {
      $setOnInsert: {
        fingerprint: g.fingerprint,
        source: g.source,
        kind: g.kind,
        name: g.name,
        method: g.method ?? null,
        route: g.route ?? null,
        firstSeenAt: now,
        status: 'OPEN',
      },
      $set: set,
      $inc: { count: 1 },
      $push: { occurrences: { $each: [occurrence], $slice: -MAX_OCCURRENCES } },
    };

    // Two first occurrences at once can both try to insert; the loser retries
    // as an update.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const before = await this.model
          .findOneAndUpdate({ fingerprint: g.fingerprint }, update, { upsert: true })
          .select('status')
          .lean();
        if (before?.status === 'RESOLVED') {
          await this.model.updateOne(
            { _id: before._id, status: 'RESOLVED' },
            { $set: { status: 'OPEN', reopenedAt: now } },
          );
        }
        return;
      } catch (err: any) {
        if (err?.code === 11000 && attempt === 0) continue;
        // console, not the Nest logger: logging this through the logger would
        // try to store it, fail the same way, and loop.
        console.error(`[ErrorLogService] could not record an error: ${err?.message ?? err}`);
        return;
      }
    }
  }

  // ── Admin ──

  async list(q: Record<string, any>) {
    const page = Math.max(Number(q.page) || 1, 1);
    const pageSize = Math.min(Math.max(Number(q.pageSize) || 25, 1), 100);
    const filter = this.filterFrom(q);

    const [rows, total] = await Promise.all([
      this.model
        .find(filter)
        .select({ stack: 0, componentStack: 0, fingerprint: 0 })
        .slice('occurrences', -1)
        .sort({ lastSeenAt: -1 })
        .skip((page - 1) * pageSize)
        .limit(pageSize)
        .lean(),
      this.model.countDocuments(filter),
    ]);

    return {
      rows: rows.map(({ occurrences, ...r }: any) => ({
        ...r,
        lastOccurrence: occurrences?.[occurrences.length - 1] ?? null,
      })),
      total,
      page,
      pageSize,
    };
  }

  async summary() {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [open, resolved, ignored, openFrontend, openBackend, new24h, seen24h] = await Promise.all([
      this.model.countDocuments({ status: 'OPEN' }),
      this.model.countDocuments({ status: 'RESOLVED' }),
      this.model.countDocuments({ status: 'IGNORED' }),
      this.model.countDocuments({ status: 'OPEN', source: 'FRONTEND' }),
      this.model.countDocuments({ status: 'OPEN', source: 'BACKEND' }),
      this.model.countDocuments({ firstSeenAt: { $gte: since } }),
      this.model.countDocuments({ lastSeenAt: { $gte: since }, status: { $ne: 'IGNORED' } }),
    ]);
    return {
      open,
      resolved,
      ignored,
      all: open + resolved + ignored,
      openFrontend,
      openBackend,
      newLast24h: new24h,
      seenLast24h: seen24h,
    };
  }

  async findOne(id: string) {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Error not found');
    const doc: any = await this.model.findById(id).select({ fingerprint: 0 }).lean();
    if (!doc) throw new NotFoundException('Error not found');
    doc.occurrences = [...(doc.occurrences ?? [])].reverse();
    return doc;
  }

  async setStatus(ids: string[], status: ErrorStatus, actor: any) {
    const valid = ids.filter((id) => Types.ObjectId.isValid(id)).map((id) => new Types.ObjectId(id));
    if (!valid.length) throw new BadRequestException('No errors selected');
    const res = await this.model.updateMany(
      { _id: { $in: valid } },
      {
        $set: {
          status,
          statusChangedAt: new Date(),
          statusChangedBy: actor?.name || actor?.email || 'Admin',
        },
      },
    );
    return { updated: res.modifiedCount ?? 0 };
  }

  private filterFrom(q: Record<string, any>) {
    const filter: Record<string, any> = {};
    const status = String(q.status || '').toUpperCase();
    if ((ERROR_STATUSES as readonly string[]).includes(status)) filter.status = status;
    const source = String(q.source || '').toUpperCase();
    if ((ERROR_SOURCES as readonly string[]).includes(source)) filter.source = source;
    const kind = String(q.kind || '').toUpperCase();
    if ((ERROR_KINDS as readonly string[]).includes(kind)) filter.kind = kind;

    const { from, to } = resolveRange(String(q.range || 'all'), q.from, q.to);
    if (from || to) {
      filter.lastSeenAt = {};
      if (from) filter.lastSeenAt.$gte = from;
      if (to) filter.lastSeenAt.$lt = to;
    }

    const search = typeof q.search === 'string' ? q.search.trim().slice(0, 100) : '';
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i');
      filter.$or = [
        { message: rx },
        { name: rx },
        { module: rx },
        { route: rx },
        { 'occurrences.email': rx },
        { 'occurrences.userName': rx },
        { 'occurrences.path': rx },
        { 'occurrences.digest': rx },
      ];
    }
    return filter;
  }
}
