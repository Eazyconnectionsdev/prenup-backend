// src/cases/schemas/case.schema.ts

import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, SchemaTypes, Types } from 'mongoose';
import { caseTrackingPlugin } from '../../tracking/case-tracking.plugin';

export type CaseDocument = Case & Document;

@Schema({ _id: false })
export class PartnerInviteDetails {
  @Prop({ default: null })
  firstName?: string;

  @Prop({ default: null })
  middleName?: string;

  @Prop({ default: null })
  lastName?: string;

  @Prop({ default: null })
  email?: string;

  @Prop({ default: null })
  mobileNumber?: string;

  @Prop({
    enum: ['Fiancé', 'Fiancée', 'Partner'],
    default: null,
  })
  relationshipStatus?: string;

  @Prop({
    type: Date,
    default: null,
  })
  targetWeddingDate?: Date | null;

  @Prop({ default: null })
  personalMessage?: string;
}

export const PartnerInviteDetailsSchema =
  SchemaFactory.createForClass(PartnerInviteDetails);

/** How urgent a case is for staff. New cases start LOW. */
export const CASE_PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'];

export const AGREEMENT_TYPES = [
  'prenup-marriage',
  'prenup-civil',
  'postnup-marriage',
  'postnup-civil',
  // Legacy: cohabitation cases from before the living-arrangement question.
  'cohabitation',
  // Cohabitation, split by the couple's living arrangement.
  'cohabitation-living',
  'cohabitation-planning',
  'help-choose',
] as const;

@Schema({ _id: false })
export class OnboardingInfo {
  @Prop({ type: Boolean, default: false })
  completed!: boolean;

  // The service the owner picked in the selector, held here until a payment
  // completes. Choosing a service is not buying one: `Case.agreementType` is
  // written only once the case is paid for, so until then this is the case's
  // provisional pick -- it prices the payment screen, re-fills the selector,
  // and can be changed as often as the owner likes.
  @Prop({ type: String, enum: AGREEMENT_TYPES, default: null })
  pendingAgreementType?: string | null;

  @Prop({ type: Date, default: null })
  completedAt?: Date | null;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  completedBy?: Types.ObjectId | null;

  @Prop({ type: Boolean, default: false })
  residesInUK!: boolean;

  // The planned ceremony date given at checkout (YYYY-MM-DD) and its timing
  // check (ceremony-timing.ts). A payment for a case whose ceremony is close
  // makes it High priority and emails the case managers (ceremony-priority.ts),
  // so these must be stored: without them on the schema the save drops them.
  @Prop({ type: String, default: null })
  ceremonyDate?: string | null;

  @Prop({ type: String, default: null })
  ceremonyTimingStatus?: string | null;

  @Prop({ type: Boolean, default: false })
  ceremonyTimingAcknowledged?: boolean;

  @Prop({ type: Date, default: null })
  ceremonyTimingAcknowledgedAt?: Date | null;
}

export const OnboardingInfoSchema = SchemaFactory.createForClass(OnboardingInfo);

export enum CaseWorkflowStatus {
  NOT_PAID = 'NOT_PAID',

  DRAFT = 'DRAFT',

  COUPLE_SUBMITTED = 'COUPLE_SUBMITTED',

  CM_APPROVED = 'CM_APPROVED',

  PRE_LAWYER_PENDING = 'PRE_LAWYER_PENDING',

  PRE_LAWYER_COMPLETED = 'PRE_LAWYER_COMPLETED',

  LAWYERS_ASSIGNED = 'LAWYERS_ASSIGNED',

         
  LAWYER_CLIENT_CONFIRMATION =
  'LAWYER_CLIENT_CONFIRMATION',

  LAWYER_REVIEW = 'LAWYER_REVIEW',

  LAWYER_REVIEW_COMPLETED =
  'LAWYER_REVIEW_COMPLETED',

  LAWYER_ILA_PENDING =
  'LAWYER_ILA_PENDING',

  LAWYER_SIGNOFF_COMPLETE =
  'LAWYER_SIGNOFF_COMPLETE',

  COMPLETED = 'COMPLETED',

  CANCELLED = 'CANCELLED',

  ARCHIVED = 'ARCHIVED',
}

//
// SECTION STATUS
//

@Schema({ _id: false })
export class SectionStatus {
  @Prop({ default: false })
  submitted!: boolean;

  @Prop({
    type: Types.ObjectId,
    ref: 'User',
    default: null,
  })
  submittedBy?: Types.ObjectId | null;

  @Prop({
    type: Date,
    default: null,
  })
  submittedAt?: Date | null;

  @Prop({
    default: false,
  })
  locked!: boolean;

  @Prop({
    type: Types.ObjectId,
    ref: 'User',
    default: null,
  })
  lockedBy?: Types.ObjectId | null;

  @Prop({
    type: Date,
    default: null,
  })
  lockedAt?: Date | null;

  @Prop({
    type: Types.ObjectId,
    ref: 'User',
    default: null,
  })
  unlockedBy?: Types.ObjectId | null;

  @Prop({
    type: Date,
    default: null,
  })
  unlockedAt?: Date | null;
}

export const SectionStatusSchema =
  SchemaFactory.createForClass(
    SectionStatus,
  );

//
// PRE QUESTIONNAIRE
//

@Schema({ _id: false })
export class PreQuestionnaire {
  /**
   * The questionnaire's original flat list of answers, before `responses`.
   * Nothing writes it any more, and some older cases hold values that are not
   * text. It accepts anything so that one of those can never stop the whole
   * case from saving (it did: every autosave and submit on such a case failed
   * with "Cast to [string] failed").
   */
  @Prop({
    type: [SchemaTypes.Mixed],
    default: [],
  })
  answers!: unknown[];

  /**
   * The pre-lawyer questionnaire form, keyed by field name. `answers` above
   * predates it and only ever held a flat list, so the structured form lives
   * here and the two are kept side by side.
   */
  @Prop({
    type: Object,
    default: {},
  })
  responses?: Record<string, any>;

  @Prop({
    type: Types.ObjectId,
    ref: 'Lawyer',
    default: null,
  })
  selectedLawyer?: Types.ObjectId | null;

  @Prop({
    type: Date,
    default: null,
  })
  selectedAt?: Date | null;

  @Prop({
    default: false,
  })
  submitted?: boolean;

  @Prop({
    type: Types.ObjectId,
    ref: 'User',
    default: null,
  })
  submittedBy?: Types.ObjectId | null;

  @Prop({
    type: Date,
    default: null,
  })
  submittedAt?: Date | null;

  @Prop({
    default: false,
  })
  locked?: boolean;

  @Prop({
    type: Types.ObjectId,
    ref: 'User',
    default: null,
  })
  lockedBy?: Types.ObjectId | null;

  @Prop({
    type: Date,
    default: null,
  })
  lockedAt?: Date | null;

  /**
   * When the partner last saved answers without submitting (autosave). Set
   * means the questionnaire is in progress; it stays once submitted.
   */
  @Prop({
    type: Date,
    default: null,
  })
  draftSavedAt?: Date | null;

  /**
   * Each time a case manager or admin reset this partner's solicitor choice,
   * reopened their questionnaire or changed their lawyer: who, when, why, and
   * what was there before. Kept, never cleared, so nothing is lost by a reset.
   */
  @Prop({
    type: [SchemaTypes.Mixed],
    default: [],
  })
  resetHistory?: PreQuestionnaireReset[];
}

export type PreQuestionnaireReset = {
  kind: 'lawyer-reset' | 'questionnaire-reopened' | 'lawyer-change';
  at: Date;
  by: Types.ObjectId;
  byRole?: string;
  reason: string;
  previousLawyer?: Types.ObjectId | null;
  previousLawyerName?: string | null;
  previousSelectedAt?: Date | null;
  newLawyer?: Types.ObjectId | null;
  newLawyerName?: string | null;
  previousSubmittedAt?: Date | null;
};

export const PreQuestionnaireSchema =
  SchemaFactory.createForClass(
    PreQuestionnaire,
  );

//
// STAGES & REVIEW ENUMS
//

export enum PaymentStatus {
  PENDING = 'PENDING',
  INITIATED = 'INITIATED',
  FAILED = 'FAILED',
  COMPLETED = 'COMPLETED',
  PARTIALLY_REFUNDED = 'PARTIALLY_REFUNDED',
  REFUNDED = 'REFUNDED',
}

// The record of what was paid for the case. Written by the payment screen and
// then left alone, so the case always says which service was paid for and how
// much, not merely that a payment happened.
//
// Card data is deliberately NOT kept here: the payment screen sends a card
// number and CVC, the service keeps only the last four digits and the brand,
// and discards the rest. Nothing in this document could be used to charge a
// card again.
@Schema({ _id: false })
export class CasePayment {
  @Prop({ type: String, default: 'dummy' })
  provider!: string;

  // Our own reference, shown back to the client as the receipt number.
  @Prop({ type: String, default: null })
  reference?: string | null;

  @Prop({
    type: String,
    enum: Object.values(PaymentStatus),
    default: PaymentStatus.PENDING,
  })
  status!: PaymentStatus;

  // The service this payment bought, as an AGREEMENT_TYPES id. Kept beside the
  // case's own agreementType so that if the service is ever changed, what was
  // actually paid for is still on record.
  @Prop({ type: String, enum: AGREEMENT_TYPES, default: null })
  agreementType?: string | null;

  // Whole currency units (pounds), to two decimal places. The price is a
  // server-side constant and is never taken from the request.
  @Prop({ type: Number, default: 0 })
  amount!: number;

  @Prop({ type: String, default: 'GBP' })
  currency!: string;

  @Prop({ type: String, default: null })
  email?: string | null;

  @Prop({ type: String, default: null })
  nameOnCard?: string | null;

  @Prop({ type: String, default: null })
  cardBrand?: string | null;

  @Prop({ type: String, default: null })
  cardLast4?: string | null;

  @Prop({ type: String, default: null })
  country?: string | null;

  @Prop({ type: String, default: null })
  postalCode?: string | null;

  @Prop({ type: Date, default: null })
  paidAt?: Date | null;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  paidBy?: Types.ObjectId | null;
}

export const CasePaymentSchema = SchemaFactory.createForClass(CasePayment);

export enum PartnerReviewStatus {
  IN_PROGRESS = 'IN_PROGRESS',
  FINAL_SUBMIT = 'FINAL_SUBMIT',
  IN_REVIEW = 'IN_REVIEW',
  APPROVED = 'APPROVED',
}

export enum MutualApprovalStatus {
  PENDING = 'PENDING',
  COMPLETED = 'COMPLETED',
}

@Schema({ _id: false })
export class ReviewTimelineEntry {
  @Prop({ type: String, required: true })
  action!: string;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  actor?: Types.ObjectId | null;

  @Prop({
    type: String,
    enum: ['PRIMARY', 'SECONDARY', 'SYSTEM'],
    default: 'PRIMARY',
  })
  actorRole!: 'PRIMARY' | 'SECONDARY' | 'SYSTEM';

  @Prop({
    type: String,
    enum: Object.values(PartnerReviewStatus),
    default: PartnerReviewStatus.IN_PROGRESS,
  })
  p1Status!: PartnerReviewStatus;

  @Prop({
    type: String,
    enum: Object.values(PartnerReviewStatus),
    default: PartnerReviewStatus.IN_PROGRESS,
  })
  p2Status!: PartnerReviewStatus;

  @Prop({
    type: String,
    enum: Object.values(MutualApprovalStatus),
    default: MutualApprovalStatus.PENDING,
  })
  mutualStatus!: MutualApprovalStatus;

  @Prop({ type: Date, default: () => new Date() })
  timestamp!: Date;

  @Prop({ type: String, default: null })
  notes?: string | null;
}

export const ReviewTimelineEntrySchema =
  SchemaFactory.createForClass(ReviewTimelineEntry);

//
// APPROVAL
//

@Schema({ _id: false })
export class Approval {
  @Prop({ type: Boolean, default: false })
  user1Approved!: boolean;

  @Prop({ type: Date, default: null })
  user1ApprovedAt!: Date | null;

  @Prop({ type: Boolean, default: false })
  user2Approved!: boolean;

  @Prop({ type: Date, default: null })
  user2ApprovedAt!: Date | null;

  @Prop({
    type: String,
    enum: Object.values(PartnerReviewStatus),
    default: PartnerReviewStatus.IN_PROGRESS,
  })
  p1ReviewStatus!: PartnerReviewStatus;

  @Prop({
    type: String,
    enum: Object.values(PartnerReviewStatus),
    default: PartnerReviewStatus.IN_PROGRESS,
  })
  p2ReviewStatus!: PartnerReviewStatus;

  @Prop({
    type: String,
    enum: Object.values(MutualApprovalStatus),
    default: MutualApprovalStatus.PENDING,
  })
  mutualApprovalAndSnapshot!: MutualApprovalStatus;

  @Prop({ type: Date, default: null })
  mutualApprovalCompletedAt?: Date | null;

  @Prop({ type: [ReviewTimelineEntrySchema], default: [] })
  reviewTimeline!: ReviewTimelineEntry[];

  @Prop({ type: Object, default: null })
  snapshotData?: any;

  @Prop({ type: Types.ObjectId, default: null })
  disapprovedBy!: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  disapprovedAt!: Date | null;

  @Prop({ type: String, default: null })
  disapprovalReason!: string | null;

  @Prop({ type: Boolean, default: false })
  lawyerApproved!: boolean;

  @Prop({ type: Date, default: null })
  lawyerApprovedAt!: Date | null;

  @Prop({ type: Types.ObjectId, default: null })
  approvedLawyer!: Types.ObjectId | null;

  @Prop({ type: Boolean, default: false })
  caseManagerApproved!: boolean;

  @Prop({ type: Date, default: null })
  caseManagerApprovedAt!: Date | null;

  @Prop({ type: Types.ObjectId, default: null })
  approvedBy!: Types.ObjectId | null;
}

export const ApprovalSchema =
  SchemaFactory.createForClass(
    Approval,
  );

//
// MY INFORMATION
//

@Schema({ _id: false })
export class MyInformation {
  @Prop({ type: Object, default: {} })
  personalInformation?: any;

  @Prop({ type: Object, default: {} })
  legalDeclaration?: any;

  @Prop({ type: Object, default: {} })
  familyAndDependents?: any;

  @Prop({ type: Object, default: {} })
  individualAssets?: any;

  @Prop({ type: Object, default: {} })
  incomeAndRevenue?: any;

  @Prop({ type: Object, default: {} })
  liabilitiesAndDebts?: any;
}

export const MyInformationSchema =
  SchemaFactory.createForClass(
    MyInformation,
  );

//
// PARTNER INFORMATION
//

@Schema({ _id: false })
export class PartnerInformation {
  @Prop({ type: Object, default: {} })
  personalInformation?: any;

  @Prop({ type: Object, default: {} })
  legalDeclaration?: any;

  @Prop({ type: Object, default: {} })
  familyAndDependents?: any;

  @Prop({ type: Object, default: {} })
  individualAssets?: any;

  @Prop({ type: Object, default: {} })
  incomeAndRevenue?: any;

  @Prop({ type: Object, default: {} })
  liabilitiesAndDebts?: any;
}

export const PartnerInformationSchema =
  SchemaFactory.createForClass(
    PartnerInformation,
  );

//
// MATRIMONIAL AGREEMENT & INTENTIONS
//

export const FUTURE_ASSETS_TREATMENTS = [
  'SeparateToAcquirer',
  'FamilyUseJoint',
  'PooledEqually',
  'Custom',
] as const;

export const FUTURE_GIFTS_TREATMENTS = [
  'SeparateToRecipient',
  'JointEqually',
  'Custom',
] as const;

export const INHERITANCE_SELECTIONS = ['NoneExpected', 'LogDetails'] as const;

// 'FutureExpectation' is shown as "Expected" and 'PendingProbate' as
// "Pending (in probate or settlement)".
export const INHERITANCE_STATUSES = [
  'FutureExpectation',
  'PendingProbate',
  'Received',
] as const;

export const SPOUSAL_MAINTENANCE_INTENTIONS = [
  'MutualWaiver',
  'CareerSacrificeOnly',
  'Custom',
] as const;

// Current answers first. The older codes are still accepted so cases saved
// before the questions were reworded keep validating; the form no longer
// offers them.
export const CRITICAL_ILLNESS_SAFEGUARDS = [
  'ReviewAgreement',
  'NoSpecificReview',
  'Custom',
  // legacy
  'TermsFixed',
  'Voidable',
] as const;

export const DEATH_WILLS_ALIGNMENTS = [
  'FollowWills',
  'ReviewOnDeath',
  'Custom',
  // legacy
  'MirrorDivorce',
  'ProvideDifferently',
  'Unsure',
] as const;

export const REVIEW_TRIGGER_TYPES = ['Never', 'Standard', 'Custom'] as const;

// 'career_change' is shown as "a significant change in health, disability
// or ability to work".
export const STANDARD_MILESTONES = [
  'child_birth',
  'career_change',
  'financial_change',
  '5_year',
  '10_year',
] as const;

export const ASSET_TREATMENTS = [
  'KeepSeparate',
  'ShareEqually',
  'Contribution',
  'Percentage',
  'Custom',
] as const;

export const INHERITANCE_CURRENCIES = [
  'GBP',
  'USD',
  'EUR',
  'AUD',
  'CAD',
] as const;

// One expected or pending inheritance in the register. Amounts are kept as
// entered (strings) so a partly filled row never fails to save.
@Schema({ _id: false })
export class InheritanceEntry {
  @Prop({ type: String, default: null })
  id?: string | null;

  @Prop({ type: String, default: null })
  recipientPartner?: string | null;

  @Prop({ type: String, enum: INHERITANCE_STATUSES, default: null })
  inheritanceStatus?: string | null;

  @Prop({ type: String, default: null })
  composition?: string | null;

  @Prop({ type: String, default: null })
  originalAmount?: string | null;

  @Prop({ type: String, enum: INHERITANCE_CURRENCIES, default: null })
  originalCurrency?: string | null;

  @Prop({ type: String, default: null })
  gbpEquivalent?: string | null;

  @Prop({ type: String, default: null })
  basisOfEstimate?: string | null;

  @Prop({ type: String, enum: ASSET_TREATMENTS, default: null })
  treatment?: string | null;

  @Prop({ type: String, default: '' })
  contributionText?: string;

  @Prop({ type: String, default: '' })
  percentageValue?: string;

  @Prop({ type: String, default: '' })
  customText?: string;
}

export const InheritanceEntrySchema =
  SchemaFactory.createForClass(InheritanceEntry);

// The enforceability gates: any 'Yes' flags the case for the case manager.
@Schema({ _id: false })
export class SpecialCircumstances {
  @Prop({ type: String, enum: ['Yes', 'No'], default: 'No' })
  pregnancyOrAdoption?: string;

  @Prop({ type: String, enum: ['Yes', 'No'], default: 'No' })
  sharedBusiness?: string;

  @Prop({ type: String, enum: ['Yes', 'No'], default: 'No' })
  financialReliance?: string;

  @Prop({ type: String, enum: ['Yes', 'No'], default: 'No' })
  coOwnedRealEstate?: string;

  @Prop({ type: String, enum: ['Yes', 'No'], default: 'No' })
  highValueAssets?: string;

  @Prop({ type: String, enum: ['Yes', 'No'], default: 'No' })
  priorDependents?: string;
}

export const SpecialCircumstancesSchema =
  SchemaFactory.createForClass(SpecialCircumstances);

@Schema({ _id: false })
export class MatrimonialAgreement {
  @Prop({ type: String, enum: FUTURE_ASSETS_TREATMENTS, default: null })
  futureAssetsTreatment?: string | null;

  @Prop({ type: String, default: '' })
  customFutureAssets?: string;

  @Prop({ type: String, enum: FUTURE_GIFTS_TREATMENTS, default: null })
  futureGiftsTreatment?: string | null;

  @Prop({ type: String, default: '' })
  customFutureGifts?: string;

  @Prop({ type: String, enum: INHERITANCE_SELECTIONS, default: null })
  inheritanceSelection?: string | null;

  @Prop({ type: [InheritanceEntrySchema], default: [] })
  inheritanceEntries?: InheritanceEntry[];

  @Prop({ type: String, enum: SPOUSAL_MAINTENANCE_INTENTIONS, default: null })
  spousalMaintenanceIntention?: string | null;

  @Prop({ type: String, default: '' })
  customSpousalMaintenance?: string;

  @Prop({ type: String, enum: CRITICAL_ILLNESS_SAFEGUARDS, default: null })
  criticalIllnessSafeguard?: string | null;

  @Prop({ type: String, default: '' })
  customHealthSafeguards?: string;

  @Prop({ type: String, enum: DEATH_WILLS_ALIGNMENTS, default: null })
  deathWillsAlignment?: string | null;

  @Prop({ type: String, default: '' })
  customDeathWills?: string;

  @Prop({ type: String, enum: REVIEW_TRIGGER_TYPES, default: null })
  reviewTriggerType?: string | null;

  @Prop({ type: [String], enum: STANDARD_MILESTONES, default: [] })
  standardMilestones?: string[];

  @Prop({ type: String, default: '' })
  customReviewTriggers?: string;

  @Prop({ type: SpecialCircumstancesSchema, default: {} })
  specialCircumstances?: SpecialCircumstances;

  @Prop({ type: String, default: '' })
  specialCircumstancesOverview?: string;
}

export const MatrimonialAgreementSchema =
  SchemaFactory.createForClass(MatrimonialAgreement);

//
// JOINT INFORMATION
//

@Schema({ _id: false })
export class JointInformation {
  @Prop({ type: Object, default: {} })
  jointAssets?: any;

  @Prop({ type: Object, default: {} })
  jointIncomeAndRevenue?: any;

  @Prop({ type: Object, default: {} })
  jointLiabilitiesAndDebts?: any;

  // No default: the joint section counts this form as filled in as soon as the
  // field exists, so it must stay absent until the couple actually saves it
  @Prop({ type: MatrimonialAgreementSchema })
  matrimonialAgreement?: MatrimonialAgreement;
}

export const JointInformationSchema =
  SchemaFactory.createForClass(
    JointInformation,
  );

//
// INDEPENDENT LEGAL ADVICE
//

@Schema({ _id: false })
export class IndependentLegalAdvice {
  @Prop({ type: Object, default: {} })
  solicitorDetails?: any;

  @Prop({ type: Object, default: {} })
  lawyerQuestionnaire?: any;

  @Prop({ type: Object, default: {} })
  reviewAndSign?: any;
}

export const IndependentLegalAdviceSchema =
  SchemaFactory.createForClass(
    IndependentLegalAdvice,
  );

//
// CASE
//
//
// CASE
//

@Schema({
  timestamps: true,
})
export class Case {
  @Prop({
    default: 'Untitled case',
  })
  title!: string;

  /**
   * Human-readable case identifier shown on the frontend.
   * Format: CASE-YYYY-NNNNN (e.g. CASE-2026-00001).
   * Generated once on creation; all internal lookups still use _id.
   */
  @Prop({
    type: String,
    unique: true,
    sparse: true,
    default: null,
  })
  caseNumber?: string | null;

  @Prop({
    default: false,
  })
  paymentCompleted?: boolean;

  @Prop({
    type: String,
    enum: Object.values(PaymentStatus),
    default: PaymentStatus.PENDING,
  })
  paymentStatus!: PaymentStatus;

  @Prop({
    type: CasePaymentSchema,
    default: null,
  })
  payment?: CasePayment | null;
  @Prop({
    type: Date,
    default: null,
  })
  paidAt?: Date | null;

  // When Partner 1 and Partner 2 were fixed: at the first successful payment
  // (the payer is P1), never changed afterwards. See case-roles.ts.
  @Prop({ type: Date, default: null })
  rolesEstablishedAt?: Date | null;

  // 'payment' (the payer became P1) or 'staff' (marked paid by staff).
  @Prop({ type: String, default: null })
  rolesEstablishedBy?: string | null;

  // An initial payment in progress ({ by, at }), so a second attempt for the
  // same case cannot also go through. Cleared when the payment ends.
  @Prop({ type: Object, default: null })
  paymentClaim?: { by: Types.ObjectId; at: Date } | null;

  @Prop({
    type: String,
    enum: AGREEMENT_TYPES,
    default: null,
  })
  agreementType?: string | null;

  @Prop({
    type: OnboardingInfoSchema,
    default: {},
  })
  onboarding?: OnboardingInfo;

  @Prop({
    type: Object,
    default: null,
  })
  inviteCredentials?: {
    email: string;
    password: string;
    createdAt: Date;
  };

  @Prop({
    type: Types.ObjectId,
    ref: 'User',
    required: true,
  })
  owner!: Types.ObjectId;

  @Prop({
    type: Types.ObjectId,
    ref: 'User',
    default: null,
  })
  invitedUser?: Types.ObjectId | null;

  @Prop({
    type: String,
    default: null,
  })
  invitedEmail?: string | null;

  @Prop({
    type: String,
    default: null,
  })
  inviteToken?: string | null;

  @Prop({
    type: Date,
    default: null,
  })
  inviteTokenExpires?: Date | null;

  // =====================================================
  // QUESTIONNAIRE DATA
  // =====================================================

  @Prop({
    type: MyInformationSchema,
    default: {},
  })
  myInformation!: MyInformation;

  @Prop({
    type: PartnerInformationSchema,
    default: {},
  })
  partnerInformation!: PartnerInformation;

  @Prop({
    type: JointInformationSchema,
    default: {},
  })
  jointInformation!: JointInformation;

  @Prop({
    type: IndependentLegalAdviceSchema,
    default: {},
  })
  independentLegalAdvice!: IndependentLegalAdvice;

  // =====================================================
  // PRE LAWYER QUESTIONNAIRE
  // =====================================================

  @Prop({
    type: PreQuestionnaireSchema,
    default: {},
  })
  preQuestionnaireUser1!: PreQuestionnaire;

  @Prop({
    type: PreQuestionnaireSchema,
    default: {},
  })
  preQuestionnaireUser2!: PreQuestionnaire;

  // =====================================================
  // APPROVAL
  // =====================================================

  @Prop({
    type: ApprovalSchema,
    default: {},
  })
  approval?: Approval;

  // =====================================================
  // SECTION STATUS
  // =====================================================

  @Prop({
    type: {
      myInformation: SectionStatusSchema,
      partnerInformation: SectionStatusSchema,
      jointInformation: SectionStatusSchema,
      independentLegalAdvice: SectionStatusSchema,
    },
    default: {},
  })
  status!: {
    myInformation?: SectionStatus;
    partnerInformation?: SectionStatus;
    jointInformation?: SectionStatus;
    independentLegalAdvice?: SectionStatus;
  };

  // =====================================================
  // LOCKING
  // =====================================================

  @Prop({
    default: false,
  })
  fullyLocked?: boolean;

  @Prop({
    type: Types.ObjectId,
    ref: 'User',
    default: null,
  })
  fullyLockedBy?: Types.ObjectId | null;

  @Prop({
    type: Date,
    default: null,
  })
  fullyLockedAt?: Date | null;

  // =====================================================
  // CASE WORKFLOW
  // =====================================================

  @Prop({
    default: false,
  })
  partnerInvited!: boolean;

  @Prop({
    type: String,
    enum: Object.values(
      CaseWorkflowStatus,
    ),
    default:
      CaseWorkflowStatus.NOT_PAID,
  })
  workflowStatus!: CaseWorkflowStatus;

  // =====================================================
  // CASE MANAGER
  // =====================================================

  @Prop({
    type: Types.ObjectId,
    ref: 'User',
    default: null,
  })
  assignedCaseManager?: Types.ObjectId | null;

  @Prop({
    default: false,
  })
  cmApproved?: boolean;

  @Prop({
    type: Date,
    default: null,
  })
  cmApprovedAt?: Date | null;

  @Prop({
    type: Types.ObjectId,
    ref: 'User',
    default: null,
  })
  cmApprovedBy?: Types.ObjectId | null;

  @Prop({
    type: String,
    default: null,
  })
  cmReturnReason?: string | null;

  // The case manager's note to each partner when the case was returned to
  // draft. Each partner is shown and emailed only their own.
  @Prop({
    type: Object,
    default: null,
  })
  cmReturnNotes?: { p1?: string; p2?: string } | null;

  // =====================================================
  // CLIENT CONFIRMATION
  // =====================================================

  @Prop({
    default: false,
  })
  p1Confirmed?: boolean;

  @Prop({
    default: false,
  })
  p2Confirmed?: boolean;

  @Prop({
    type: Date,
    default: null,
  })
  p1ConfirmedAt?: Date | null;

  @Prop({
    type: Date,
    default: null,
  })
  p2ConfirmedAt?: Date | null;

  // When the case manager last emailed both partners asking them to confirm
  // their information (CaseManagerService.requestCoupleApproval), and who.
  @Prop({
    type: Date,
    default: null,
  })
  coupleApprovalRequestedAt?: Date | null;

  @Prop({
    type: Types.ObjectId,
    ref: 'User',
    default: null,
  })
  coupleApprovalRequestedBy?: Types.ObjectId | null;

  // When staff were told the paid case (paidAt) still had no case manager
  // after 3 hours (UnassignedCaseAlertService); sent once.
  @Prop({ type: Date, default: null })
  unassignedAlertSentAt?: Date | null;

  // =====================================================
  // LAWYERS
  // =====================================================

  @Prop({
    type: Types.ObjectId,
    ref: 'Lawyer',
    default: null,
  })
  assignedLawyerP1?: Types.ObjectId | null;

  @Prop({
    type: Types.ObjectId,
    ref: 'Lawyer',
    default: null,
  })
  assignedLawyerP2?: Types.ObjectId | null;

  @Prop({
    type: Date,
    default: null,
  })
  lawyersAssignedAt?: Date | null;

  @Prop({
    type: Types.ObjectId,
    ref: 'User',
    default: null,
  })
  lawyersAssignedBy?: Types.ObjectId | null;

  // =====================================================
  // PRIORITY
  // =====================================================

  @Prop({
    enum: CASE_PRIORITIES,
    default: 'LOW',
  })
  priority!: string;

  // =====================================================
  // LEGAL STAGE
  // =====================================================

  @Prop({
    default: false,
  })
  p1LawyerApproved?: boolean;

  @Prop({
    default: false,
  })
  p2LawyerApproved?: boolean;

  @Prop({
    type: Date,
    default: null,
  })
  p1LawyerApprovedAt?: Date | null;

  @Prop({
    type: Date,
    default: null,
  })
  p2LawyerApprovedAt?: Date | null;

  // =====================================================
  // AGREEMENT STAGE
  // =====================================================

  @Prop({
    default: false,
  })
  executionPackGenerated?: boolean;

  @Prop({
    type: Date,
    default: null,
  })
  executionPackGeneratedAt?: Date | null;

  @Prop({
    default: false,
  })
  readyForArchive?: boolean;

  // =====================================================
  // COMPLETION
  // =====================================================

  @Prop({
    type: Date,
    default: null,
  })
  completedAt?: Date | null;

  @Prop({
    type: Date,
    default: null,
  })
  archivedAt?: Date | null;

  // =====================================================
  // SET ASIDE (the owner joined their partner's case instead)
  // The case, its data and its Case ID are kept; the ID is never reused.
  // =====================================================

  @Prop({
    type: Date,
    default: null,
  })
  abandonedAt?: Date | null;

  // =====================================================
  // INACTIVITY REMINDERS (CaseInactivityReminderService)
  // Written without touching updatedAt, which is what "inactive" is read
  // from. The count starts again after any activity.
  // =====================================================

  @Prop({ type: Date, default: null })
  inactivityReminderSentAt?: Date | null;

  @Prop({ type: Number, default: 0 })
  inactivityReminderCount?: number;

  @Prop({
    type: Types.ObjectId,
    ref: 'User',
    default: null,
  })
  abandonedBy?: Types.ObjectId | null;

  @Prop({
    type: String,
    default: null,
  })
  abandonedReason?: string | null;

  @Prop({
    type: Types.ObjectId,
    ref: 'Case',
    default: null,
  })
  supersededByCaseId?: Types.ObjectId | null;

  // =====================================================
  // VERSION TRACKING
  // =====================================================

  @Prop({
    default: 1,
  })
  currentVersion!: number;

  @Prop({
    default: 0,
  })
  totalVersions!: number;

  // =====================================================
  // QUICK DASHBOARD STATS
  // =====================================================

  @Prop({
    default: 0,
  })
  totalNotes!: number;

  @Prop({
    default: 0,
  })
  totalDocuments!: number;

  @Prop({
    default: 0,
  })
  totalTimelineEntries!: number;



  // =====================================================
// ILA
// =====================================================

@Prop({
  default: false,
})
p1ILACompleted?: boolean;

@Prop({
  default: false,
})
p2ILACompleted?: boolean;

@Prop({
  type: Date,
  default: null,
})
p1ILACompletedAt?: Date | null;

@Prop({
  type: Date,
  default: null,
})
p2ILACompletedAt?: Date | null;

@Prop({
  type: String,
  default: null,
})
p1ILAFile?: string | null;

@Prop({
  type: String,
  default: null,
})
p2ILAFile?: string | null;


// =====================================================
// LAWYER SIGNOFF
// =====================================================

@Prop({
  default: false,
})
p1LawyerSigned?: boolean;

@Prop({
  default: false,
})
p2LawyerSigned?: boolean;

@Prop({
  type: Date,
  default: null,
})
p1LawyerSignedAt?: Date | null;

@Prop({
  type: Date,
  default: null,
})
p2LawyerSignedAt?: Date | null;

@Prop({
  default: false,
})
dualLawyerSignoffCompleted?: boolean;

@Prop({
  type: Date,
  default: null,
})
dualLawyerSignoffCompletedAt?: Date | null;


// =====================================================
// FINAL CLIENT CONFIRMATION
// =====================================================

@Prop({
  default: false,
})
finalP1Confirmed?: boolean;

@Prop({
  default: false,
})
finalP2Confirmed?: boolean;

@Prop({
  type: Date,
  default: null,
})
finalP1ConfirmedAt?: Date | null;

@Prop({
  type: Date,
  default: null,
})
finalP2ConfirmedAt?: Date | null;


// =====================================================
// CURRENT AGREEMENT
// =====================================================

@Prop({
  type: String,
  default: null,
})
currentAgreementVersion?: string | null;

@Prop({
  type: Types.ObjectId,
  ref: 'AgreementVersion',
  default: null,
})
currentAgreementId?: Types.ObjectId | null;

// =====================================================
// Lawyer review tracking
// =====================================================


@Prop({
  default: false,
})
lawyerReviewCompleted?: boolean;

@Prop({
  type: Date,
  default: null,
})
lawyerReviewCompletedAt?: Date | null;

@Prop({
  type: PartnerInviteDetailsSchema,
  default: {},
})
partnerInviteDetails?: PartnerInviteDetails;

}
export const CaseSchema =
  SchemaFactory.createForClass(
    Case,
  );

// Sparse unique index so existing documents with caseNumber: null are not
// forced to conflict while still preventing duplicate caseNumbers.
CaseSchema.index({ caseNumber: 1 }, { unique: true, sparse: true });

// The fields every case lookup starts from: a partner's own case, the case
// lists by stage, and a case manager's assigned cases. MongoDB builds these
// when the server starts if they are missing.
CaseSchema.index({ owner: 1 });
CaseSchema.index({ invitedUser: 1 });
CaseSchema.index({ workflowStatus: 1 });
CaseSchema.index({ assignedCaseManager: 1 });

// Status, payment and assignment history for the audit reports.
CaseSchema.plugin(caseTrackingPlugin);
