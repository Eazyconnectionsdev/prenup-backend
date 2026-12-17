import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { S3Service } from '../common/s3.service';

/**
 * Permanently deletes cases, clients, case managers and lawyers, for clearing
 * test data before going live (Admin -> Data Management).
 *
 * Everything linked is removed with them so no screen is left pointing at a
 * record that no longer exists:
 *   case          every document in any collection that carries its caseId
 *                 (versions, locks, notes, documents, timeline, audit and
 *                 status history, invites, payments, security events...),
 *                 and the uploaded files behind its documents;
 *                 accounts that pointed at it are reset to "no case".
 *                 With deleteAccounts, the clients on it (Partner 1 and
 *                 Partner 2) are deleted too, so their emails can register
 *                 again; a client who is also on another case is kept.
 *   client        their own cases (as above); on a case where they were only
 *                 the invited partner they are unlinked from it.
 *   case manager  unassigned from their cases; their agreement locks released.
 *   lawyer        their profile and login; removed from every case that chose
 *                 or was assigned them; their photo deleted from storage.
 * Admin and superadmin accounts are never deleted here.
 */
export type DataKind = 'cases' | 'clients' | 'case-managers' | 'lawyers';
export type DataDeleteOptions = { resetCaseNumbers?: boolean; deleteAccounts?: boolean };
type KeptAccount = { name: string; email: string; otherCases: string[] };
export const DATA_KINDS: DataKind[] = ['cases', 'clients', 'case-managers', 'lawyers'];

const oids = (ids: string[]) =>
  [...new Set(ids)].filter((id) => Types.ObjectId.isValid(id)).map((id) => new Types.ObjectId(id));
const fullName = (u: any) =>
  u ? [u.firstName, u.middleName, u.lastName].filter(Boolean).join(' ').trim() || u.name || '' : '';

@Injectable()
export class AdminDataService {
  private readonly logger = new Logger(AdminDataService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly s3Service: S3Service,
  ) {}

  private col(name: string) {
    return this.connection.db!.collection(name);
  }

  // ----------------------------------------------------------------- listing

  async summary() {
    const users = this.col('users');
    const [cases, paidCases, clients, caseManagers, lawyers, admins] = await Promise.all([
      this.col('cases').countDocuments(),
      this.col('cases').countDocuments({ paymentCompleted: true }),
      users.countDocuments({ role: 'end_user' }),
      users.countDocuments({ role: 'case_manager' }),
      this.col('lawyers').countDocuments(),
      users.countDocuments({ role: { $in: ['admin', 'superadmin'] } }),
    ]);
    return { cases, paidCases, clients, caseManagers, lawyers, admins };
  }

  async list(kind: DataKind, search = '') {
    const q = search.trim();
    const rx = q ? new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') : null;
    const users = this.col('users');

    if (kind === 'cases') {
      const all = await this.col('cases')
        .find({}, { projection: { caseNumber: 1, owner: 1, invitedUser: 1, invitedEmail: 1, workflowStatus: 1, paymentCompleted: 1, agreementType: 1, createdAt: 1 } })
        .sort({ createdAt: -1 })
        .toArray();
      const people = await users
        .find({ _id: { $in: all.flatMap((c: any) => [c.owner, c.invitedUser]).filter(Boolean) } }, { projection: { firstName: 1, lastName: 1, email: 1 } })
        .toArray();
      const byId = new Map(people.map((u: any) => [String(u._id), u]));
      return all
        .map((c: any) => {
          const o = byId.get(String(c.owner));
          const p = byId.get(String(c.invitedUser));
          return {
            _id: String(c._id),
            caseNumber: c.caseNumber ?? '',
            owner: fullName(o) || o?.email || '',
            ownerEmail: o?.email ?? '',
            partner: fullName(p) || p?.email || c.invitedEmail || '',
            workflowStatus: c.workflowStatus ?? '',
            paid: Boolean(c.paymentCompleted),
            agreementType: c.agreementType ?? null,
            createdAt: c.createdAt ?? null,
          };
        })
        .filter((r) => !rx || rx.test(`${r.caseNumber} ${r.owner} ${r.ownerEmail} ${r.partner}`));
    }

    if (kind === 'lawyers') {
      const all = await this.col('lawyers')
        .find({}, { projection: { name: 1, firstName: 1, lastName: 1, workEmail: 1, directEmail: 1, company: 1, status: 1, createdAt: 1 } })
        .sort({ createdAt: -1 })
        .toArray();
      const companies = await this.col('companies')
        .find({ _id: { $in: all.map((l: any) => l.company).filter(Boolean) } }, { projection: { name: 1 } })
        .toArray();
      const companyName = new Map(companies.map((c: any) => [String(c._id), c.name]));
      const rows = await Promise.all(
        all.map(async (l: any) => ({
          _id: String(l._id),
          name: fullName(l) || l.name || '',
          email: l.workEmail || l.directEmail || '',
          firm: companyName.get(String(l.company)) ?? '',
          status: l.status ?? '',
          cases: await this.col('cases').countDocuments(this.lawyerCaseFilter([l._id])),
          createdAt: l.createdAt ?? null,
        })),
      );
      return rows.filter((r) => !rx || rx.test(`${r.name} ${r.email} ${r.firm}`));
    }

    const role = kind === 'clients' ? 'end_user' : 'case_manager';
    const all = await users
      .find({ role }, { projection: { firstName: 1, middleName: 1, lastName: 1, email: 1, active: 1, createdAt: 1, lastLoginAt: 1 } })
      .sort({ createdAt: -1 })
      .toArray();
    const rows = await Promise.all(
      all.map(async (u: any) => ({
        _id: String(u._id),
        name: fullName(u),
        email: u.email ?? '',
        active: u.active !== false,
        cases:
          kind === 'clients'
            ? await this.col('cases').countDocuments({ $or: [{ owner: u._id }, { invitedUser: u._id }] })
            : await this.col('cases').countDocuments({ assignedCaseManager: u._id }),
        createdAt: u.createdAt ?? null,
        lastLoginAt: u.lastLoginAt ?? null,
      })),
    );
    return rows.filter((r) => !rx || rx.test(`${r.name} ${r.email}`));
  }

  // ---------------------------------------------------------------- planning

  private lawyerCaseFilter(lawyerIds: Types.ObjectId[]) {
    return {
      $or: [
        { 'preQuestionnaireUser1.selectedLawyer': { $in: lawyerIds } },
        { 'preQuestionnaireUser2.selectedLawyer': { $in: lawyerIds } },
        { assignedLawyerP1: { $in: lawyerIds } },
        { assignedLawyerP2: { $in: lawyerIds } },
      ],
    };
  }

  /** Collections (other than cases) that hold records of these cases. */
  private async caseLinkedCounts(caseIds: Types.ObjectId[]) {
    const out: Record<string, number> = {};
    if (!caseIds.length) return out;
    const filter = { $or: [{ caseId: { $in: caseIds } }, { caseId: { $in: caseIds.map(String) } }, { case: { $in: caseIds } }] };
    for (const name of (await this.connection.db!.listCollections().toArray()).map((c) => c.name)) {
      if (name === 'cases' || name === 'users' || name.startsWith('system.')) continue;
      const n = await this.col(name).countDocuments(filter);
      if (n) out[name] = n;
    }
    return out;
  }

  /**
   * The client accounts on these cases: those on no other case are deleted
   * with them; those also on another case are kept (and listed, so the admin
   * knows why).
   */
  private async caseAccounts(found: any[], caseIds: Types.ObjectId[]) {
    const users = this.col('users');
    const ids = new Set<string>();
    found.forEach((c: any) => [c.owner, c.invitedUser].filter(Boolean).forEach((u: any) => ids.add(String(u))));
    (await users.find({ inviteCaseId: { $in: caseIds } }, { projection: { _id: 1 } }).toArray()).forEach((u: any) =>
      ids.add(String(u._id)),
    );
    // Clients only: staff are never deleted from the Cases tab.
    const people = await users
      .find({ _id: { $in: oids([...ids]) }, role: 'end_user' }, { projection: { firstName: 1, middleName: 1, lastName: 1, email: 1, inviteCaseId: 1 } })
      .toArray();
    const remove: Types.ObjectId[] = [];
    const kept: KeptAccount[] = [];
    for (const u of people as any[]) {
      const others = await this.col('cases')
        .find(
          {
            _id: { $nin: caseIds },
            $or: [{ owner: u._id }, { invitedUser: u._id }, ...(u.inviteCaseId ? [{ _id: u.inviteCaseId }] : [])],
          },
          { projection: { caseNumber: 1 } },
        )
        .toArray();
      if (others.length) {
        kept.push({ name: fullName(u), email: u.email ?? '', otherCases: others.map((c: any) => c.caseNumber || String(c._id)) });
      } else {
        remove.push(u._id);
      }
    }
    return { remove, kept };
  }

  /** What deleting these records would remove or change, without doing it. */
  async preview(kind: DataKind, ids: string[], opts: DataDeleteOptions = {}) {
    const plan = await this.plan(kind, ids, opts);
    return {
      kind,
      selected: plan.selected,
      skipped: plan.skipped,
      keptAccounts: plan.keptAccounts,
      willDelete: {
        cases: plan.caseIds.length,
        clients: kind === 'clients' || kind === 'cases' ? plan.userIds.length : 0,
        caseManagers: kind === 'case-managers' ? plan.userIds.length : 0,
        lawyers: plan.lawyerIds.length,
        lawyerLogins: kind === 'lawyers' ? plan.userIds.length : 0,
        linkedRecords: await this.caseLinkedCounts(plan.caseIds),
      },
      willChange: {
        casesUnlinkedFromPartner: plan.unlinkPartnerCaseIds.length,
        casesUnassignedFromCaseManager: kind === 'case-managers' ? await this.col('cases').countDocuments({ assignedCaseManager: { $in: plan.userIds } }) : 0,
        casesLosingLawyer: kind === 'lawyers' ? await this.col('cases').countDocuments(this.lawyerCaseFilter(plan.lawyerIds)) : 0,
      },
    };
  }

  private async plan(kind: DataKind, rawIds: string[], opts: DataDeleteOptions = {}) {
    if (!DATA_KINDS.includes(kind)) throw new BadRequestException('Unknown data type');
    const ids = oids(rawIds ?? []);
    if (!ids.length) throw new BadRequestException('Select at least one record');
    const users = this.col('users');
    let caseIds: Types.ObjectId[] = [];
    let userIds: Types.ObjectId[] = [];
    let lawyerIds: Types.ObjectId[] = [];
    let unlinkPartnerCaseIds: Types.ObjectId[] = [];
    let keptAccounts: KeptAccount[] = [];
    let selected = 0;

    if (kind === 'cases') {
      const found = await this.col('cases').find({ _id: { $in: ids } }, { projection: { _id: 1, owner: 1, invitedUser: 1 } }).toArray();
      caseIds = found.map((c: any) => c._id);
      selected = caseIds.length;
      if (opts.deleteAccounts && caseIds.length) {
        const accounts = await this.caseAccounts(found, caseIds);
        userIds = accounts.remove;
        keptAccounts = accounts.kept;
      }
    } else if (kind === 'clients' || kind === 'case-managers') {
      const role = kind === 'clients' ? 'end_user' : 'case_manager';
      // Only accounts of that role: an admin id slipped in is never touched.
      userIds = (await users.find({ _id: { $in: ids }, role }, { projection: { _id: 1 } }).toArray()).map((u: any) => u._id);
      selected = userIds.length;
      if (kind === 'clients') {
        caseIds = (await this.col('cases').find({ owner: { $in: userIds } }, { projection: { _id: 1 } }).toArray()).map((c: any) => c._id);
        unlinkPartnerCaseIds = (
          await this.col('cases').find({ invitedUser: { $in: userIds }, owner: { $nin: userIds } }, { projection: { _id: 1 } }).toArray()
        ).map((c: any) => c._id);
      }
    } else {
      const found = await this.col('lawyers').find({ _id: { $in: ids } }, { projection: { _id: 1, user: 1, userId: 1 } }).toArray();
      lawyerIds = found.map((l: any) => l._id);
      selected = lawyerIds.length;
      const logins = new Set<string>();
      found.forEach((l: any) => [l.user, l.userId].filter(Boolean).forEach((u: any) => logins.add(String(u))));
      (await users.find({ lawyerProfile: { $in: lawyerIds } }, { projection: { _id: 1 } }).toArray()).forEach((u: any) => logins.add(String(u._id)));
      // Only lawyer logins, never a staff account that happens to be linked.
      userIds = (await users.find({ _id: { $in: oids([...logins]) }, role: 'lawyer' }, { projection: { _id: 1 } }).toArray()).map((u: any) => u._id);
    }
    return { selected, skipped: ids.length - selected, caseIds, userIds, lawyerIds, unlinkPartnerCaseIds, keptAccounts };
  }

  // ---------------------------------------------------------------- deleting

  async delete(kind: DataKind, ids: string[], confirm: string, actor: any, opts: DataDeleteOptions = {}) {
    if (confirm !== 'DELETE') throw new BadRequestException('Type DELETE to confirm');
    const plan = await this.plan(kind, ids, opts);
    if (!plan.selected) throw new BadRequestException('None of the selected records exist any more');
    // Checked before anything is deleted, so a refused reset never leaves a
    // half-done deletion behind.
    if (opts.resetCaseNumbers) {
      const remaining = await this.col('cases').countDocuments({ _id: { $nin: plan.caseIds } });
      if (remaining > 0) {
        throw new BadRequestException(
          `Case numbering can only be reset when no cases are left (${remaining} would remain)`,
        );
      }
    }
    const removed: Record<string, number> = {};
    const add = (k: string, n: number) => { if (n) removed[k] = (removed[k] ?? 0) + n; };
    const users = this.col('users');
    const cases = this.col('cases');

    // 1. Cases (and everything that carries their caseId).
    if (plan.caseIds.length) {
      // The files themselves, while their records still say where they are.
      const files = await this.col('case_documents')
        .find({ caseId: { $in: plan.caseIds }, fileKey: { $ne: null } }, { projection: { fileKey: 1 } })
        .toArray();
      for (const f of files as any[]) {
        await this.s3Service.deleteFromBucket(f.fileKey).catch((err) =>
          this.logger.warn(`Could not delete ${f.fileKey} from S3: ${err?.message}`),
        );
      }
      const filter = { $or: [{ caseId: { $in: plan.caseIds } }, { caseId: { $in: plan.caseIds.map(String) } }, { case: { $in: plan.caseIds } }] };
      for (const name of (await this.connection.db!.listCollections().toArray()).map((c) => c.name)) {
        if (name === 'cases' || name === 'users' || name.startsWith('system.')) continue;
        add(name, (await this.col(name).deleteMany(filter)).deletedCount ?? 0);
      }
      await users.updateMany(
        { inviteCaseId: { $in: plan.caseIds } },
        { $set: { inviteCaseId: null, invitedBy: null, invitedUser: null, paymentDone: false, paymentLock: null } },
      );
      await cases.updateMany({ supersededByCaseId: { $in: plan.caseIds } }, { $set: { supersededByCaseId: null } });
      add('cases', (await cases.deleteMany({ _id: { $in: plan.caseIds } })).deletedCount ?? 0);
    }

    // 2. Clients who were only the invited partner on someone else's case.
    if (plan.unlinkPartnerCaseIds.length) {
      await cases.updateMany(
        { _id: { $in: plan.unlinkPartnerCaseIds } },
        { $set: { invitedUser: null, invitedEmail: null, partnerInvited: false, inviteToken: null, inviteTokenExpires: null } },
      );
      add('casesUnlinkedFromPartner', plan.unlinkPartnerCaseIds.length);
    }

    // 3. Case managers: unassign, release locks.
    if (kind === 'case-managers') {
      add('casesUnassigned', (await cases.updateMany({ assignedCaseManager: { $in: plan.userIds } }, { $set: { assignedCaseManager: null } })).modifiedCount ?? 0);
      add('agreement_locks', (await this.col('agreement_locks').deleteMany({ lockedBy: { $in: plan.userIds } })).deletedCount ?? 0);
    }

    // 4. Lawyers: off every case, photo out of storage, profile gone.
    if (plan.lawyerIds.length) {
      const L = plan.lawyerIds;
      for (const field of ['preQuestionnaireUser1.selectedLawyer', 'preQuestionnaireUser2.selectedLawyer', 'assignedLawyerP1', 'assignedLawyerP2']) {
        add('casesLosingLawyer', (await cases.updateMany({ [field]: { $in: L } }, { $set: { [field]: null } })).modifiedCount ?? 0);
      }
      const photos = await this.col('lawyers').find({ _id: { $in: L }, photoKey: { $ne: null } }, { projection: { photoKey: 1 } }).toArray();
      for (const p of photos as any[]) {
        if (p.photoKey) await this.s3Service.deleteFromBucket(p.photoKey).catch(() => undefined);
      }
      add('lawyers', (await this.col('lawyers').deleteMany({ _id: { $in: L } })).deletedCount ?? 0);
    }

    // 5. The accounts themselves (never admins: plan() only picked the role).
    if (plan.userIds.length) {
      const everyId = plan.userIds;
      await users.updateMany({ $or: [{ invitedBy: { $in: everyId } }, { invitedUser: { $in: everyId } }] }, { $set: { invitedBy: null, invitedUser: null } });
      add('security_events', (await this.col('security_events').deleteMany({ userId: { $in: everyId } })).deletedCount ?? 0);
      add('accounts', (await users.deleteMany({ _id: { $in: everyId }, role: { $nin: ['admin', 'superadmin'] } })).deletedCount ?? 0);
    }

    // 6. Optionally start Case IDs again from 00001 once no case is left.
    let caseNumbersReset = false;
    if (opts.resetCaseNumbers && (await cases.countDocuments()) === 0) {
      await this.col('counters').deleteMany({ _id: { $regex: /^case-/ } as any });
      caseNumbersReset = true;
    }

    // Who cleared what, kept in the audit log.
    const actorId = actor?.id ?? actor?._id;
    await this.col('audit_logs').insertOne({
      module: 'Admin',
      entityType: 'DataDeletion',
      action: 'DELETED',
      notes: `Admin data deletion (${kind}${kind === 'cases' && opts.deleteAccounts ? ', with client accounts' : ''}): ${plan.selected} selected; removed ${JSON.stringify(removed)}${plan.keptAccounts.length ? `; kept ${plan.keptAccounts.length} account(s) on other cases` : ''}${caseNumbersReset ? '; case numbering reset' : ''}`,
      userId: actorId && Types.ObjectId.isValid(String(actorId)) ? new Types.ObjectId(String(actorId)) : null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    this.logger.warn(`Data deletion by ${actorId}: ${kind} x${plan.selected} -> ${JSON.stringify(removed)}`);

    return { kind, selected: plan.selected, removed, caseNumbersReset, keptAccounts: plan.keptAccounts };
  }
}
