import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Model, Types } from 'mongoose';
import Stripe from 'stripe';
import { AUDIT_EVENT } from '../common/audit-log/events/audit.event';
import { AuditAction, AuditModule } from '../common/audit-log/enum/audit-action.enum';
import { RequestContext, userDisplayName } from '../common/request-context';
import { Case, CaseDocument, CaseWorkflowStatus, PaymentStatus } from '../cases/schemas/case.schema';
import { User } from '../users/schemas/user.schema';
import {
  assertNoOtherPaidCase,
  CHECKOUT_SESSION_TTL_MS,
  claimInitialPayment,
  establishCaseRoles,
  otherPersonOf,
  releasePaymentClaim,
  setAsideDuplicateDrafts,
} from '../cases/case-roles';
import { getNextSeq } from '../utils/case-number.util';
import { chosenAgreementType } from '../cases/service-pricing';
import { MailService } from '../mail/mail.service';
import { applyPaymentPriority } from '../cases/ceremony-priority';

// Front-end pages Stripe Checkout may return to.
const CHECKOUT_RETURN_PATHS = ['/onboarding', '/dashboard2'];
import { AGREEMENT_TYPE_LABELS, paymentLabel, SERVICE_GROUP_LABELS, serviceGroupOf } from '../tracking/labels';
import {
  PAID_STATUSES,
  PaymentTransaction,
  PaymentTransactionDocument,
  ProcessedStripeEvent,
  ProcessedStripeEventDocument,
  TransactionStatus,
  TransactionType,
} from './schemas/payment-transaction.schema';

const CURRENCY = 'gbp';

export const formatMoney = (minor: number, currency = CURRENCY) =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency: currency.toUpperCase() }).format(
    (minor || 0) / 100,
  );

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);
  private client: any = null;

  constructor(
    @InjectModel(PaymentTransaction.name)
    private readonly txModel: Model<PaymentTransactionDocument>,
    @InjectModel(ProcessedStripeEvent.name)
    private readonly eventModel: Model<ProcessedStripeEventDocument>,
    @InjectModel(Case.name) private readonly caseModel: Model<CaseDocument>,
    @InjectModel(User.name) private readonly userModel: Model<any>,
    @InjectModel('Counter') private readonly counterModel: Model<any>,
    private readonly mailService: MailService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /**
   * One entry in the case's audit trail (its Audit Log tab). `by` is the
   * person the entry is about (the payer, or the staff member); entries with
   * nobody behind them (Stripe events) read as System.
   */
  private audit(
    caseId: any,
    action: AuditAction,
    notes: string,
    opts: {
      by?: any;
      /** The payer is always an applicant; staff default to their own role. */
      payer?: boolean;
      /** The transaction the entry is about. */
      entityId?: any;
      changedFields?: Record<string, { old: any; new: any }>;
    } = {},
  ) {
    if (!caseId) return;
    const by = opts.by ? String(opts.by) : '';
    const userId = Types.ObjectId.isValid(by) ? by : null;
    try {
      this.eventEmitter.emit(AUDIT_EVENT, {
        module: AuditModule.PAYMENT,
        entityType: 'Payment',
        entityId: opts.entityId ?? caseId,
        caseId,
        action,
        userId,
        userRole: !userId ? 'System' : opts.payer ? 'end_user' : RequestContext.get()?.user?.role,
        stage: 'Registration and payment',
        notes,
        changedFields: opts.changedFields,
      });
    } catch (err) {
      this.logger.error(`Could not add a payment audit entry for case ${caseId}`, err instanceof Error ? err.stack : String(err));
    }
  }

  private serviceName(agreementType?: string | null) {
    return (agreementType && (AGREEMENT_TYPE_LABELS as any)[agreementType]) || agreementType || 'None';
  }

  /** Which fee setting priced a service group: the pricing version of the quote. */
  private pricingBasis(group: string) {
    if (Number(process.env[`PAYMENT_FEE_GBP_${group}`])) return `PAYMENT_FEE_GBP_${group} setting`;
    if (Number(process.env.PAYMENT_FEE_GBP)) return 'PAYMENT_FEE_GBP setting';
    return 'standard fee';
  }

  /**
   * Email the customer about a transaction once. The claim on
   * `customerNotifiedAt` is atomic, so two callers finishing the same
   * checkout (the webhook and the return page) send one email. A mail
   * problem is logged; it never fails the payment.
   */
  private async notifyCustomerOnce(
    tx: PaymentTransactionDocument,
    send: (to: string, firstName: string | null) => Promise<unknown>,
    payerId?: string | null,
  ) {
    try {
      const claimed = await this.txModel.updateOne(
        { _id: tx._id, customerNotifiedAt: null },
        { $set: { customerNotifiedAt: new Date() } },
      );
      if (!claimed.modifiedCount) return;
      const id = payerId || (tx.customerId ? String(tx.customerId) : null);
      const user: any = id && Types.ObjectId.isValid(id)
        ? await this.userModel.findById(id).select('email firstName').lean()
        : null;
      const to = user?.email || tx.customerEmail;
      if (!to) return;
      await send(to, user?.firstName ?? null);
    } catch (err: any) {
      this.logger.error(`Could not email the customer about ${tx.transactionId}: ${err?.message || err}`);
    }
  }


  get configured() {
    return !!process.env.STRIPE_SECRET_KEY;
  }

  private stripe(): any {
    if (!this.configured) {
      throw new ServiceUnavailableException('Online payments are not configured');
    }
    if (!this.client) this.client = new (Stripe as any)(process.env.STRIPE_SECRET_KEY);
    return this.client;
  }

  private async nextId(prefix: 'TXN' | 'RFD') {
    const year = new Date().getFullYear();
    const seq = await getNextSeq(this.counterModel, `${prefix.toLowerCase()}-${year}`);
    return `${prefix}-${year}-${String(seq).padStart(6, '0')}`;
  }

  quote(agreementType?: string | null) {
    const group = serviceGroupOf(agreementType);
    const pounds =
      Number(process.env[`PAYMENT_FEE_GBP_${group}`]) || Number(process.env.PAYMENT_FEE_GBP) || 499;
    const amount = Math.round(pounds * 100);
    return {
      amount,
      currency: CURRENCY,
      display: formatMoney(amount),
      service: agreementType ?? null,
      serviceGroup: group,
      serviceLabel: (agreementType && AGREEMENT_TYPE_LABELS[agreementType]) || SERVICE_GROUP_LABELS[group],
    };
  }

  /**
   * Turns the owner's provisional pick into the case's service.
   *
   * Choosing a service does not write `agreementType` -- paying for one does,
   * so every path that marks a case paid has to settle it, and the pick is
   * cleared once it has been honoured. A case that somehow reaches payment
   * with neither is left alone rather than guessed at.
   */
  private commitChosenService(c: CaseDocument) {
    const chosen = chosenAgreementType(c);
    if (chosen && !c.agreementType) c.agreementType = chosen;
    if (c.onboarding?.pendingAgreementType) {
      c.onboarding.pendingAgreementType = null;
      c.markModified('onboarding');
    }
  }

  private isPaid(c: any) {
    return (
      c.paymentCompleted ||
      [PaymentStatus.COMPLETED, PaymentStatus.PARTIALLY_REFUNDED].includes(c.paymentStatus)
    );
  }

  private async loadCaseFor(caseId: string, user: any) {
    if (!Types.ObjectId.isValid(caseId)) throw new BadRequestException('Invalid case id');
    const c = await this.caseModel.findById(caseId);
    if (!c) throw new NotFoundException('Case not found');
    const uid = String(user?.id ?? user?._id);
    const isParty = String(c.owner) === uid || (c.invitedUser && String(c.invitedUser) === uid);
    const isStaff = ['superadmin', 'admin', 'case_manager'].includes(user?.role);
    if (!isParty && !isStaff) throw new ForbiddenException('You do not have access to this case');
    return c;
  }

  private async asSystem<T>(reason: string, fn: () => Promise<T>, keepActor = false): Promise<T> {
    const ctx = RequestContext.get();
    const prev = { system: ctx?.system, statusReason: ctx?.statusReason };
    if (!keepActor || !ctx?.user) RequestContext.set('system', true);
    RequestContext.set('statusReason', reason);
    try {
      return await fn();
    } finally {
      RequestContext.set('system', prev.system);
      RequestContext.set('statusReason', prev.statusReason);
    }
  }


  async getCasePayment(caseId: string, user: any) {
    const c = await this.loadCaseFor(caseId, user);
    // Unpaid cases have no agreementType yet, so this prices the pick.
    const q = this.quote(chosenAgreementType(c));
    return {
      ...q,
      paid: this.isPaid(c),
      paymentStatus: c.paymentStatus,
      onlinePayments: this.configured,
    };
  }

  async createCheckout(caseId: string, user: any, returnPath?: string) {
    const c = await this.loadCaseFor(caseId, user);
    if (this.isPaid(c)) throw new BadRequestException('This case has already been paid for');
    // The service is only written onto the case by the payment this starts, so
    // what there is to check (and to charge for) is the provisional pick.
    const agreementType = chosenAgreementType(c);
    if (!agreementType || agreementType === 'help-choose') {
      throw new BadRequestException('Please choose your agreement before paying');
    }
    const stripe = this.stripe();
    const q = this.quote(agreementType);
    const payer: any = await this.userModel.findById(user.id ?? user._id).lean();

    // Only one initial payment per couple: hold the case and both people for
    // the life of the checkout, so the partner cannot open a second one. The
    // same payer reopening checkout gets the session already open back,
    // never a second one that could also be paid.
    const payerId = String(user.id ?? user._id);
    try {
      await claimInitialPayment(this.roleModels, String(c._id), payerId);
    } catch (err) {
      const open = await this.openSessionOf(c, payerId, stripe);
      if (open) return open;
      throw err;
    }
    try {
      await this.closeEarlierCheckouts(c, payerId, stripe);
      return await this.openCheckout(c, payer, q, stripe, returnPath);
    } catch (err) {
      await releasePaymentClaim(this.roleModels, String(c._id));
      throw err;
    }
  }

  /**
   * Before a new checkout opens, every earlier one for this couple is closed,
   * so two can never be payable at once (one person's could otherwise still be
   * open when the other starts theirs). An open one is expired; one already
   * paid whose Stripe event has not arrived yet is recorded now, and the new
   * attempt is refused.
   */
  private async closeEarlierCheckouts(c: any, payerId: string, stripe: any) {
    const other = await otherPersonOf(this.roleModels, c, payerId);
    const people = [payerId, other].filter(Boolean).map((p) => new Types.ObjectId(p as string));
    const earlier = await this.txModel
      .find({
        type: TransactionType.PAYMENT,
        status: TransactionStatus.INITIATED,
        provider: 'stripe',
        providerSessionId: { $ne: null },
        $or: [{ caseId: c._id }, { createdBy: { $in: people } }],
      })
      .lean();

    for (const tx of earlier as any[]) {
      let session = await stripe.checkout.sessions.retrieve(tx.providerSessionId);
      if (session.status === 'open') {
        try {
          session = await stripe.checkout.sessions.expire(session.id);
        } catch {
          // It was completed in the meantime; see how it ended.
          session = await stripe.checkout.sessions.retrieve(tx.providerSessionId);
        }
      }
      if (session.payment_status === 'paid') {
        await this.finalizeSession(session);
        throw new ConflictException(
          'A payment for you or your partner has already gone through. Please refresh the page.',
        );
      }
      if (session.status === 'complete') {
        // Completed but not paid yet: a bank payment that is still clearing.
        throw new ConflictException(
          'A payment for you or your partner is still being processed. Please try again later.',
        );
      }
      await this.txModel.updateOne(
        { _id: tx._id, status: TransactionStatus.INITIATED },
        {
          $set: {
            status: TransactionStatus.CANCELLED,
            failureReason: 'Closed when a new checkout was opened',
            occurredAt: new Date(),
          },
        },
      );
    }
  }

  /** The payer's own checkout for this case that is still open, if any. */
  private async openSessionOf(c: any, payerId: string, stripe: any) {
    const fresh: any = await this.caseModel.findById(c._id).select('paymentClaim').lean();
    if (String(fresh?.paymentClaim?.by ?? '') !== payerId) return null;
    const tx: any = await this.txModel
      .findOne({
        caseId: c._id,
        type: TransactionType.PAYMENT,
        status: TransactionStatus.INITIATED,
        createdBy: new Types.ObjectId(payerId),
      })
      .sort({ initiatedAt: -1 })
      .lean();
    if (!tx?.providerSessionId) return null;
    try {
      const session = await stripe.checkout.sessions.retrieve(tx.providerSessionId);
      if (session?.status === 'open' && session.url) {
        return { url: session.url, sessionId: session.id, transactionId: tx.transactionId };
      }
    } catch (e) {
      this.logger.warn(`Could not reopen checkout ${tx.providerSessionId}: ${(e as Error).message}`);
    }
    return null;
  }

  private get roleModels() {
    return { caseModel: this.caseModel as any, userModel: this.userModel as any };
  }

  private async openCheckout(c: any, payer: any, q: any, stripe: any, returnPath?: string) {
    const transactionId = await this.nextId('TXN');
    const front = (process.env.FRONTEND_URL || 'http://localhost:3000').replace(/\/$/, '');
    // Where Stripe sends the applicant back: only pages that run the
    // agreement-selection flow, never an arbitrary path.
    const back = CHECKOUT_RETURN_PATHS.includes(returnPath ?? '') ? returnPath! : '/onboarding';

    const tx = await this.txModel.create({
      transactionId,
      type: TransactionType.PAYMENT,
      status: TransactionStatus.INITIATED,
      caseId: c._id,
      caseNumber: c.caseNumber ?? null,
      customerId: payer?._id ?? null,
      customerName: userDisplayName(payer),
      customerEmail: payer?.email ?? null,
      service: c.agreementType,
      serviceGroup: q.serviceGroup,
      amount: q.amount,
      currency: q.currency,
      provider: 'stripe',
      initiatedAt: new Date(),
      occurredAt: new Date(),
      createdBy: payer?._id ?? null,
    });

    const metadata = {
      caseId: String(c._id),
      caseNumber: c.caseNumber ?? '',
      transactionId,
      userId: String(payer?._id ?? ''),
    };
    const session = await stripe.checkout.sessions.create(
      {
        mode: 'payment',
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: q.currency,
              unit_amount: q.amount,
              product_data: {
                name: q.serviceLabel,
                description: 'Fixed fee for both partners, including two independent lawyers',
              },
            },
          },
        ],
        customer_email: payer?.email || undefined,
        // Closes before the payment claim lapses (case-roles.ts), so this
        // page can never still be payable once the partner may start one.
        expires_at: Math.floor((Date.now() + CHECKOUT_SESSION_TTL_MS) / 1000),
        client_reference_id: String(c._id),
        metadata,
        payment_intent_data: { metadata },
        success_url: `${front}${back}?payment=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${front}${back}?payment=cancelled`,
      },
      { idempotencyKey: transactionId },
    );

    tx.providerSessionId = session.id;
    tx.providerReference = session.id;
    await tx.save();

    const previousStatus = c.paymentStatus ?? null;
    if (c.paymentStatus !== PaymentStatus.INITIATED) {
      c.paymentStatus = PaymentStatus.INITIATED;
      await c.save();
    }

    this.audit(
      c._id,
      AuditAction.PAYMENT_INITIATED,
      `Price calculated: ${q.display} for ${q.serviceLabel} (pricing: ${this.pricingBasis(q.serviceGroup)}). ` +
        `Checkout opened, transaction ${transactionId}, case ${c.caseNumber ?? c._id}`,
      {
        by: payer?._id,
        payer: true,
        entityId: tx._id,
        changedFields: {
          'Agreement type selected': { old: null, new: this.serviceName(q.service) },
          Price: { old: null, new: q.display },
          ...(previousStatus !== PaymentStatus.INITIATED
            ? { 'Payment status': { old: paymentLabel(previousStatus), new: paymentLabel(PaymentStatus.INITIATED) } }
            : {}),
        },
      },
    );
    return { url: session.url, sessionId: session.id, transactionId };
  }

  async verifySession(sessionId: string, user: any) {
    const session = await this.stripe().checkout.sessions.retrieve(sessionId);
    const caseId = session?.metadata?.caseId || session?.client_reference_id;
    if (!caseId) throw new NotFoundException('Payment not found');
    await this.loadCaseFor(caseId, user);
    if (session.payment_status === 'paid') await this.finalizeSession(session);
    const tx = await this.txModel.findOne({ providerSessionId: session.id }).lean();
    return {
      caseId,
      paid: session.payment_status === 'paid',
      status: session.status,
      transactionId: tx?.transactionId ?? null,
    };
  }


  async handleWebhook(rawBody: Buffer | undefined, signature: string | undefined) {
    const secret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!secret) throw new ServiceUnavailableException('Stripe webhook secret not configured');
    if (!rawBody || !signature) throw new BadRequestException('Missing Stripe signature');

    let event: any;
    try {
      event = this.stripe().webhooks.constructEvent(rawBody, signature, secret);
    } catch (err) {
      throw new BadRequestException(`Webhook signature verification failed`);
    }

    try {
      await this.eventModel.create({ eventId: event.id, type: event.type });
    } catch (err: any) {
      if (err?.code === 11000) return { received: true, duplicate: true };
      throw err;
    }

    RequestContext.set('system', true);
    try {
      await this.dispatch(event);
    } catch (err) {
      // Let Stripe retry: forget that this event was handled.
      await this.eventModel.collection.deleteOne({ eventId: event.id }).catch(() => undefined);
      this.logger.error(`Stripe event ${event.type} failed`, err instanceof Error ? err.stack : String(err));
      throw err;
    }
    return { received: true };
  }

  private async dispatch(event: any) {
    const obj = event.data?.object;
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded':
        if (obj.payment_status === 'paid') await this.finalizeSession(obj);
        break;
      case 'checkout.session.async_payment_failed':
        await this.recordFailure(obj.payment_intent, obj, 'Delayed payment failed');
        break;
      case 'checkout.session.expired':
        await this.expireSession(obj);
        break;
      case 'payment_intent.payment_failed':
        // The event carries the whole payment intent.
        await this.recordFailure(obj, null);
        break;
      case 'charge.refunded':
      case 'refund.created':
      case 'refund.updated':
      case 'refund.failed':
      case 'charge.refund.updated': {
        const pi = typeof obj.payment_intent === 'string' ? obj.payment_intent : obj.payment_intent?.id;
        if (pi) await this.syncRefunds(pi);
        break;
      }
      default:
        break;
    }
  }

  // ── Transitions ──

  private async finalizeSession(session: any) {
    const piId = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id;
    let tx =
      (session.metadata?.transactionId &&
        (await this.txModel.findOne({ transactionId: session.metadata.transactionId }))) ||
      (await this.txModel.findOne({ providerSessionId: session.id }));

    if (tx && PAID_STATUSES.includes(tx.status)) return tx; // already done

    const caseId = session.metadata?.caseId || session.client_reference_id;
    const c = caseId && Types.ObjectId.isValid(caseId) ? await this.caseModel.findById(caseId) : null;
    if (!c) {
      this.logger.warn(`Paid checkout ${session.id} has no matching case`);
      return null;
    }

    let chargeId: string | null = null;
    if (piId) {
      try {
        const pi = await this.stripe().paymentIntents.retrieve(piId);
        chargeId = typeof pi.latest_charge === 'string' ? pi.latest_charge : pi.latest_charge?.id ?? null;
      } catch {
        // The charge id is only extra detail.
      }
    }

    const now = new Date();
    if (!tx) {
      const owner: any = await this.userModel.findById(c.owner).lean();
      tx = new this.txModel({
        transactionId: await this.nextId('TXN'),
        type: TransactionType.PAYMENT,
        caseId: c._id,
        caseNumber: c.caseNumber ?? null,
        customerId: owner?._id ?? null,
        customerName: userDisplayName(owner),
        customerEmail: session.customer_details?.email || owner?.email || null,
        service: c.agreementType ?? null,
        serviceGroup: serviceGroupOf(c.agreementType),
        provider: 'stripe',
        providerSessionId: session.id,
        initiatedAt: new Date((session.created || Date.now() / 1000) * 1000),
      });
    }
    tx.status = TransactionStatus.SUCCEEDED;
    tx.amount = session.amount_total ?? tx.amount;
    tx.currency = session.currency || tx.currency || CURRENCY;
    tx.providerPaymentIntentId = piId ?? null;
    tx.providerChargeId = chargeId;
    tx.providerReference = piId || session.id;
    tx.paidAt = now;
    tx.occurredAt = now;
    tx.failureReason = null;
    tx.failureCode = null;
    await tx.save();

    const payerId = String(tx.createdBy ?? tx.customerId ?? session.metadata?.userId ?? '') || null;
    const before = { status: c.paymentStatus ?? null, agreementType: c.agreementType ?? null };
    await this.markCasePaid(c, `Payment confirmed by Stripe (${tx.transactionId})`, payerId);

    this.audit(
      c._id,
      AuditAction.PAYMENT_SUCCEEDED,
      `Payment successful: ${formatMoney(tx.amount, tx.currency)} paid by ${tx.customerName || tx.customerEmail || 'the applicant'}` +
        ` (transaction ${tx.transactionId}, Stripe ref ${tx.providerReference})`,
      {
        by: payerId,
        payer: true,
        entityId: tx._id,
        changedFields: {
          'Payment status': { old: paymentLabel(before.status), new: paymentLabel(c.paymentStatus) },
          ...(before.agreementType !== (c.agreementType ?? null)
            ? { 'Agreement type': { old: this.serviceName(before.agreementType), new: this.serviceName(c.agreementType) } }
            : {}),
        },
      },
    );

    // EM-004: payment confirmation and receipt, to the payer.
    const paid = tx;
    await this.notifyCustomerOnce(
      paid,
      (to, firstName) =>
        this.mailService.sendPaymentConfirmed(to, {
          firstName,
          paymentId: paid.transactionId,
          amount: formatMoney(paid.amount, paid.currency),
          paidAt: paid.paidAt,
          serviceName: (c.agreementType && (AGREEMENT_TYPE_LABELS as any)[c.agreementType]) || null,
        }),
      payerId,
    );
    return tx;
  }

  private async markCasePaid(c: CaseDocument, reason: string, payerId: string | null = null) {
    let closeCeremony: ReturnType<typeof applyPaymentPriority> = null;
    if (this.isPaid(c)) {
      // Should not happen (the claim stops a second checkout), but never let a
      // second payment change who Partner 1 is.
      this.logger.warn(`Case ${c.caseNumber ?? c._id} was already paid; second payment needs a refund (${reason})`);
    }
    await this.asSystem(reason, async () => {
      this.commitChosenService(c);
      c.paymentCompleted = true;
      c.paymentStatus = PaymentStatus.COMPLETED;
      if (!c.workflowStatus || c.workflowStatus === CaseWorkflowStatus.NOT_PAID) {
        c.workflowStatus = CaseWorkflowStatus.DRAFT;
      }
      // A ceremony the couple acknowledged as close makes the case High priority.
      closeCeremony = applyPaymentPriority(c);
      // The payer is Partner 1 from now on (case-roles.ts).
      await establishCaseRoles(this.roleModels, c, payerId);
      await c.save();
    });
    await releasePaymentClaim(this.roleModels, String(c._id));
    if (closeCeremony) {
      void this.mailService
        .sendCeremonyApproachingToCaseManagers(c, closeCeremony)
        .catch((err) => this.logger.error(`Close-ceremony email failed for case ${c.caseNumber ?? c._id}: ${err?.message ?? err}`));
    }
    await setAsideDuplicateDrafts(this.roleModels, c);
    await this.userModel.updateOne({ _id: c.owner }, { $set: { paymentDone: true } });
  }

  private async recordFailure(paymentIntent: any, session: any, fallbackReason?: string) {
    const stripe = this.stripe();
    const pi =
      typeof paymentIntent === 'string' ? await stripe.paymentIntents.retrieve(paymentIntent) : paymentIntent;
    if (!pi) return;
    const meta = pi.metadata || session?.metadata || {};
    const parent = meta.transactionId ? await this.txModel.findOne({ transactionId: meta.transactionId }) : null;
    const caseId = meta.caseId || parent?.caseId;
    if (!caseId || !Types.ObjectId.isValid(String(caseId))) return;
    const c = await this.caseModel.findById(caseId);
    if (!c) return;

    const err = pi.last_payment_error || {};
    const now = new Date();
    // A declined card stays on the checkout page, which shows the error and
    // lets them try again, so a burst of declines sends one email.
    const recentlyFailed = await this.txModel.exists({
      caseId: c._id,
      type: TransactionType.PAYMENT,
      status: TransactionStatus.FAILED,
      failedAt: { $gte: new Date(now.getTime() - 30 * 60 * 1000) },
    });
    const failed = await this.txModel.create({
      transactionId: await this.nextId('TXN'),
      type: TransactionType.PAYMENT,
      status: TransactionStatus.FAILED,
      caseId: c._id,
      caseNumber: c.caseNumber ?? null,
      customerId: parent?.customerId ?? c.owner,
      customerName: parent?.customerName ?? null,
      customerEmail: parent?.customerEmail ?? null,
      service: parent?.service ?? c.agreementType ?? null,
      serviceGroup: parent?.serviceGroup ?? serviceGroupOf(c.agreementType),
      amount: pi.amount ?? parent?.amount ?? 0,
      currency: pi.currency || CURRENCY,
      provider: 'stripe',
      providerSessionId: parent?.providerSessionId ?? session?.id ?? null,
      providerPaymentIntentId: pi.id,
      providerChargeId: typeof err.charge === 'string' ? err.charge : null,
      providerReference: (typeof err.charge === 'string' && err.charge) || pi.id,
      originalTransactionId: parent?.transactionId ?? null,
      originalPaymentId: parent?._id ?? null,
      failureCode: err.decline_code || err.code || null,
      failureReason: err.message || fallbackReason || 'Payment failed',
      initiatedAt: parent?.initiatedAt ?? now,
      failedAt: now,
      occurredAt: now,
    });

    this.audit(
      c._id,
      AuditAction.PAYMENT_FAILED,
      `Payment failed: transaction ${failed.transactionId}` +
        (failed.amount ? `, ${formatMoney(failed.amount, failed.currency)}` : '') +
        `. Failure category: ${failed.failureCode || 'not given'}; reason: ${failed.failureReason}`,
      {
        by: parent?.createdBy ?? null,
        payer: true,
        entityId: failed._id,
        ...(!this.isPaid(c) && c.paymentStatus !== PaymentStatus.FAILED
          ? { changedFields: { 'Payment status': { old: paymentLabel(c.paymentStatus), new: paymentLabel(PaymentStatus.FAILED) } } }
          : {}),
      },
    );

    if (!this.isPaid(c)) {
      await this.asSystem('Card payment failed', async () => {
        c.paymentStatus = PaymentStatus.FAILED;
        await c.save();
      });
      // Payment failed: payment action required, to the payer.
      if (!recentlyFailed) {
        await this.notifyCustomerOnce(
          failed,
          (to, firstName) =>
            this.mailService.sendPaymentFailed(to, {
              firstName,
              amount: failed.amount ? formatMoney(failed.amount, failed.currency) : null,
              reason: failed.failureReason,
              attemptedAt: now,
            }),
          parent?.createdBy ? String(parent.createdBy) : null,
        );
      }
      // A declined card leaves the checkout page open for another try, so
      // the claim stays until that page closes (expireSession). Only a
      // checkout that is over (a bank payment that failed later) frees it,
      // and never a claim a newer checkout has taken since.
      if (session) {
        await releasePaymentClaim(this.roleModels, String(c._id), undefined, parent?.initiatedAt ?? null);
      }
    }
  }

  private async expireSession(session: any) {
    const tx = await this.txModel.findOne({ providerSessionId: session.id });
    if (tx && tx.status === TransactionStatus.INITIATED) {
      tx.status = TransactionStatus.CANCELLED;
      tx.failureReason = 'Checkout expired before payment';
      tx.occurredAt = new Date();
      await tx.save();
    }
    const caseId = session.metadata?.caseId || session.client_reference_id;
    if (!caseId || !Types.ObjectId.isValid(caseId)) return;
    const c = await this.caseModel.findById(caseId);
    if (!c || this.isPaid(c)) return;
    const stillOpen = await this.txModel.exists({
      caseId: c._id,
      type: TransactionType.PAYMENT,
      status: TransactionStatus.INITIATED,
    });
    if (stillOpen) return;
    if (c.paymentStatus === PaymentStatus.INITIATED) {
      await this.asSystem('Checkout expired', async () => {
        c.paymentStatus = PaymentStatus.PENDING;
        await c.save();
      });
    }
    // Frees the claim this checkout held (also after a declined card), but
    // never one a newer checkout has taken since this one opened.
    const openedAt = tx?.initiatedAt ?? new Date((session.created ?? 0) * 1000 + 1000);
    await releasePaymentClaim(this.roleModels, String(c._id), undefined, openedAt);
  }

  // Mirrors every refund Stripe holds for a payment, then updates the
  // payment and case status from the refunded total.
  async syncRefunds(paymentIntentId: string, extra?: { refundId?: string; reason?: string; by?: string }) {
    const payment = await this.txModel.findOne({
      type: TransactionType.PAYMENT,
      providerPaymentIntentId: paymentIntentId,
      status: { $in: PAID_STATUSES },
    });
    if (!payment) return null;
    const list = await this.stripe().refunds.list({ payment_intent: paymentIntentId, limit: 100 });
    const issued: PaymentTransactionDocument[] = [];
    for (const r of list.data as any[]) {
      const status =
        r.status === 'succeeded'
          ? TransactionStatus.SUCCEEDED
          : r.status === 'failed'
            ? TransactionStatus.FAILED
            : r.status === 'canceled'
              ? TransactionStatus.CANCELLED
              : TransactionStatus.PENDING;
      const when = new Date((r.created || Date.now() / 1000) * 1000);
      const existing = await this.txModel.findOne({ providerRefundId: r.id });
      const wasIssued = existing?.status === TransactionStatus.SUCCEEDED;
      const row = existing ?? new this.txModel({
        transactionId: await this.nextId('RFD'),
        type: TransactionType.REFUND,
        caseId: payment.caseId,
        caseNumber: payment.caseNumber,
        customerId: payment.customerId,
        customerName: payment.customerName,
        customerEmail: payment.customerEmail,
        service: payment.service,
        serviceGroup: payment.serviceGroup,
        provider: 'stripe',
        providerPaymentIntentId: paymentIntentId,
        providerRefundId: r.id,
        providerReference: r.id,
        originalTransactionId: payment.transactionId,
        originalPaymentId: payment._id,
        initiatedAt: when,
        createdBy: extra && extra.refundId === r.id && extra.by && Types.ObjectId.isValid(extra.by) ? extra.by : null,
      });
      row.status = status;
      row.amount = r.amount;
      row.currency = r.currency || payment.currency;
      row.refundType = r.amount >= payment.amount ? 'FULL' : 'PARTIAL';
      row.refundReason =
        (extra && extra.refundId === r.id && extra.reason) || row.refundReason || r.metadata?.reason || r.reason || null;
      row.failureReason = r.failure_reason || null;
      if (status === TransactionStatus.SUCCEEDED) row.refundedAt = row.refundedAt || when;
      row.occurredAt = row.refundedAt || when;
      await row.save();
      if (status === TransactionStatus.SUCCEEDED && !wasIssued) issued.push(row);
    }
    return this.applyRefundTotals(payment, issued);
  }

  /**
   * Totals the refunds on a payment and updates the payment and the case.
   * `issued` are refunds that have just gone through, each recorded once in
   * the case's audit trail.
   */
  private async applyRefundTotals(payment: PaymentTransactionDocument, issued: PaymentTransactionDocument[] = []) {
    const refunds = await this.txModel
      .find({ type: TransactionType.REFUND, originalPaymentId: payment._id, status: TransactionStatus.SUCCEEDED })
      .lean();
    const total = refunds.reduce((s, r) => s + (r.amount || 0), 0);
    payment.refundedAmount = total;
    payment.status =
      total >= payment.amount
        ? TransactionStatus.REFUNDED
        : total > 0
          ? TransactionStatus.PARTIALLY_REFUNDED
          : TransactionStatus.SUCCEEDED;
    await payment.save();

    const c = await this.caseModel.findById(payment.caseId);
    if (c) {
      const next =
        payment.status === TransactionStatus.REFUNDED
          ? PaymentStatus.REFUNDED
          : payment.status === TransactionStatus.PARTIALLY_REFUNDED
            ? PaymentStatus.PARTIALLY_REFUNDED
            : PaymentStatus.COMPLETED;
      const justIssued = issued.reduce((s, r) => s + (r.amount || 0), 0);
      issued.forEach((r, i) => {
        // The totals and the case's status change go on the last one.
        const last = i === issued.length - 1;
        this.audit(
          c._id,
          AuditAction.REFUNDED,
          `Refund issued: ${formatMoney(r.amount, r.currency)} (${r.refundType === 'FULL' ? 'full' : 'partial'}) ` +
            `of payment ${payment.transactionId}. Reason: ${r.refundReason || 'not given'}. ` +
            `Refund ${r.transactionId}${r.providerReference ? `, ref ${r.providerReference}` : ''}`,
          {
            by: r.createdBy ?? null,
            entityId: r._id,
            ...(last
              ? {
                  changedFields: {
                    'Refunded total': {
                      old: formatMoney(Math.max(0, total - justIssued), payment.currency),
                      new: formatMoney(total, payment.currency),
                    },
                    ...(c.paymentStatus !== next
                      ? { 'Payment status': { old: paymentLabel(c.paymentStatus), new: paymentLabel(next) } }
                      : {}),
                  },
                }
              : {}),
          },
        );
      });
      if (c.paymentStatus !== next) {
        await this.asSystem(
          `Refund recorded (${payment.transactionId})`,
          async () => {
            c.paymentStatus = next;
            await c.save();
          },
          true,
        );
      }
    }
    return payment;
  }

  // ── Staff actions ──

  async createRefund(transactionId: string, amountPounds: number | undefined, reason: string, actor: any) {
    const payment = await this.txModel.findOne({ transactionId, type: TransactionType.PAYMENT });
    if (!payment) throw new NotFoundException('Payment not found');
    if (![TransactionStatus.SUCCEEDED, TransactionStatus.PARTIALLY_REFUNDED].includes(payment.status)) {
      throw new BadRequestException('Only a successful payment can be refunded');
    }
    const remaining = payment.amount - (payment.refundedAmount || 0);
    const amount = amountPounds == null ? remaining : Math.round(Number(amountPounds) * 100);
    if (!Number.isFinite(amount) || amount <= 0) throw new BadRequestException('Enter a refund amount');
    if (amount > remaining) {
      throw new BadRequestException(`At most ${formatMoney(remaining, payment.currency)} can still be refunded`);
    }
    const by = String(actor?.id ?? actor?._id ?? '');
    const text = (reason || '').trim().slice(0, 500) || 'Requested by customer';

    if (payment.provider === 'manual' || !payment.providerPaymentIntentId) {
      // Payment taken outside Stripe: record the refund made outside too.
      const now = new Date();
      const row = await this.txModel.create({
        transactionId: await this.nextId('RFD'),
        type: TransactionType.REFUND,
        status: TransactionStatus.SUCCEEDED,
        caseId: payment.caseId,
        caseNumber: payment.caseNumber,
        customerId: payment.customerId,
        customerName: payment.customerName,
        customerEmail: payment.customerEmail,
        service: payment.service,
        serviceGroup: payment.serviceGroup,
        amount,
        currency: payment.currency,
        provider: 'manual',
        originalTransactionId: payment.transactionId,
        originalPaymentId: payment._id,
        refundType: amount >= payment.amount ? 'FULL' : 'PARTIAL',
        refundReason: text,
        initiatedAt: now,
        refundedAt: now,
        occurredAt: now,
        createdBy: Types.ObjectId.isValid(by) ? by : null,
      });
      return this.applyRefundTotals(payment, [row]);
    }

    const refund = await this.stripe().refunds.create({
      payment_intent: payment.providerPaymentIntentId,
      amount,
      reason: 'requested_by_customer',
      metadata: { reason: text, transactionId: payment.transactionId, requestedBy: by },
    });
    return this.syncRefunds(payment.providerPaymentIntentId, { refundId: refund.id, reason: text, by });
  }

  // Staff correction: mark a case paid when the money was taken another way.
  async markPaidManually(caseId: string, actor: any) {
    if (!Types.ObjectId.isValid(caseId)) throw new BadRequestException('Invalid case id');
    const c = await this.caseModel.findById(caseId);
    if (!c) throw new NotFoundException('Case not found');
    if (!this.isPaid(c)) {
      const other = await otherPersonOf(this.roleModels, c, String(c.owner));
      await assertNoOtherPaidCase(this.roleModels, String(c._id), [String(c.owner), other ?? '']);
      const owner: any = await this.userModel.findById(c.owner).lean();
      // The case may not have an agreementType yet -- a service is only written
      // onto it when it is paid for, which is what is happening here -- so the
      // quote and the receipt are both taken from the resolved pick.
      const service = chosenAgreementType(c);
      const q = this.quote(service);
      const now = new Date();
      const tx = await this.txModel.create({
        transactionId: await this.nextId('TXN'),
        type: TransactionType.PAYMENT,
        status: TransactionStatus.SUCCEEDED,
        caseId: c._id,
        caseNumber: c.caseNumber ?? null,
        customerId: owner?._id ?? null,
        customerName: userDisplayName(owner),
        customerEmail: owner?.email ?? null,
        service,
        serviceGroup: q.serviceGroup,
        amount: q.amount,
        currency: q.currency,
        provider: 'manual',
        providerReference: 'Marked paid by staff',
        initiatedAt: now,
        paidAt: now,
        occurredAt: now,
        createdBy: actor?.id ?? actor?._id ?? null,
      });
      // Recorded as the staff member who did it.
      RequestContext.set('statusReason', `Marked as paid by staff (${tx.transactionId})`);
      const before = { status: c.paymentStatus ?? null, agreementType: c.agreementType ?? null };
      this.commitChosenService(c);
      c.paymentCompleted = true;
      c.paymentStatus = PaymentStatus.COMPLETED;
      if (!c.workflowStatus || c.workflowStatus === CaseWorkflowStatus.NOT_PAID) {
        c.workflowStatus = CaseWorkflowStatus.DRAFT;
      }
      const closeCeremony = applyPaymentPriority(c);
      // Nobody in the couple paid, so the provisional owner is Partner 1.
      await establishCaseRoles(this.roleModels, c, null);
      await c.save();
      if (closeCeremony) {
        void this.mailService
          .sendCeremonyApproachingToCaseManagers(c, closeCeremony)
          .catch((err) => this.logger.error(`Close-ceremony email failed for case ${c.caseNumber ?? c._id}: ${err?.message ?? err}`));
      }
      await setAsideDuplicateDrafts(this.roleModels, c);
      await this.userModel.updateOne({ _id: c.owner }, { $set: { paymentDone: true } });

      this.audit(
        c._id,
        AuditAction.PAYMENT_SUCCEEDED,
        `Marked as paid by staff (payment taken outside Stripe): ${q.display} for ${this.serviceName(service)}, ` +
          `transaction ${tx.transactionId} (pricing: ${this.pricingBasis(q.serviceGroup)})`,
        {
          by: actor?.id ?? actor?._id ?? null,
          entityId: tx._id,
          changedFields: {
            'Payment status': { old: paymentLabel(before.status), new: paymentLabel(c.paymentStatus) },
            ...(before.agreementType !== (c.agreementType ?? null)
              ? { 'Agreement type': { old: this.serviceName(before.agreementType), new: this.serviceName(c.agreementType) } }
              : {}),
          },
        },
      );
    }
    return c;
  }
}
