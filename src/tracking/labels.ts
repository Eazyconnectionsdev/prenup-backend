// Display labels shared by the history records and the admin reports.

// In workflow order. The report spec names most of these; the rest
// (Pre-Lawyer Completed, Client Confirmation, Sign-off Complete, Archived) are
// shown separately so the totals always add up.
export const WORKFLOW_STATUS_LABELS: Record<string, string> = {
  NOT_PAID: 'Not Paid',
  DRAFT: 'Draft',
  COUPLE_SUBMITTED: 'Couple Submitted',
  CM_APPROVED: 'CM Approved',
  PRE_LAWYER_PENDING: 'Pre-Lawyer Pending',
  PRE_LAWYER_COMPLETED: 'Pre-Lawyer Completed',
  LAWYERS_ASSIGNED: 'Lawyers Assigned',
  LAWYER_CLIENT_CONFIRMATION: 'Lawyer Client Confirmation',
  LAWYER_REVIEW: 'Lawyer Review',
  LAWYER_REVIEW_COMPLETED: 'Lawyer Review Completed',
  LAWYER_ILA_PENDING: 'ILA Pending',
  LAWYER_SIGNOFF_COMPLETE: 'Lawyer Sign-off Complete',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
  ARCHIVED: 'Archived',
};

export const WORKFLOW_ORDER = Object.keys(WORKFLOW_STATUS_LABELS);

// The statuses the report spec defines, always shown in the reports. The
// other four are shown only when a case is actually in one, so the totals
// still add up.
export const REPORT_STATUSES = [
  'NOT_PAID',
  'DRAFT',
  'COUPLE_SUBMITTED',
  'CM_APPROVED',
  'PRE_LAWYER_PENDING',
  'LAWYERS_ASSIGNED',
  'LAWYER_REVIEW',
  'LAWYER_REVIEW_COMPLETED',
  'LAWYER_ILA_PENDING',
  'COMPLETED',
  'CANCELLED',
];

export const PAYMENT_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Pending',
  INITIATED: 'Initiated',
  FAILED: 'Failed',
  COMPLETED: 'Completed',
  PARTIALLY_REFUNDED: 'Partially Refunded',
  REFUNDED: 'Refunded',
};

export const workflowLabel = (s?: string | null) =>
  s ? WORKFLOW_STATUS_LABELS[s] || s : '—';

export const paymentLabel = (s?: string | null) =>
  s ? PAYMENT_STATUS_LABELS[s] || s : '—';

// Service Type filter groups. "Help me choose" has no service yet.
export type ServiceGroup = 'PRENUPTIAL' | 'POSTNUPTIAL' | 'COHABITATION' | 'UNDECIDED';

export const SERVICE_GROUP_LABELS: Record<ServiceGroup, string> = {
  PRENUPTIAL: 'Prenuptial',
  POSTNUPTIAL: 'Postnuptial',
  COHABITATION: 'Cohabitation',
  UNDECIDED: 'Not yet chosen',
};

export const SERVICE_GROUP_TYPES: Record<ServiceGroup, (string | null)[]> = {
  PRENUPTIAL: ['prenup-marriage', 'prenup-civil'],
  POSTNUPTIAL: ['postnup-marriage', 'postnup-civil'],
  COHABITATION: ['cohabitation', 'cohabitation-living', 'cohabitation-planning'],
  UNDECIDED: ['help-choose', null],
};

// Service Type filter sub-types, narrower than a group: each exact service
// (prenup / postnup by marriage or civil partnership, cohabitation by the
// couple's living arrangement).
export const SERVICE_SUBTYPE_TYPES: Record<string, string[]> = {
  PRENUP_MARRIAGE: ['prenup-marriage'],
  PRENUP_CIVIL: ['prenup-civil'],
  POSTNUP_MARRIAGE: ['postnup-marriage'],
  POSTNUP_CIVIL: ['postnup-civil'],
  COHABITATION_LIVING: ['cohabitation-living'],
  COHABITATION_PLANNING: ['cohabitation-planning'],
};

export function serviceGroupOf(agreementType?: string | null): ServiceGroup {
  if (!agreementType) return 'UNDECIDED';
  if (agreementType.startsWith('prenup')) return 'PRENUPTIAL';
  if (agreementType.startsWith('postnup')) return 'POSTNUPTIAL';
  if (agreementType.startsWith('cohabitation')) return 'COHABITATION';
  return 'UNDECIDED';
}

export const AGREEMENT_TYPE_LABELS: Record<string, string> = {
  'prenup-marriage': 'Prenuptial Agreement (Marriage)',
  'prenup-civil': 'Prenuptial Agreement (Civil Partnership)',
  'postnup-marriage': 'Postnuptial Agreement (Marriage)',
  'postnup-civil': 'Postnuptial Agreement (Civil Partnership)',
  cohabitation: 'Cohabitation Agreement',
  'cohabitation-living': 'Cohabitation Agreement (Already Living Together)',
  'cohabitation-planning': 'Cohabitation Agreement (Planning to Live Together)',
  'help-choose': 'Help me choose',
};
