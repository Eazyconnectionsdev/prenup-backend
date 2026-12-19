import { ceremonyTimingStatus, daysUntilCeremony } from './ceremony-timing';

/**
 * The ceremony date given at checkout, when it is close enough that the
 * couple had to acknowledge the risk (29-35 days away), or has got closer
 * since. Null when there is no such date.
 */
export function closeCeremonyOf(c: any): { date: string; daysLeft: number | null } | null {
  const o = c?.onboarding ?? {};
  const date = typeof o.ceremonyDate === 'string' ? o.ceremonyDate : null;
  if (!date) return null;
  const now = ceremonyTimingStatus(date);
  const close =
    o.ceremonyTimingStatus === 'TIGHT_TIMELINE_ACK' ||
    now === 'TIGHT_TIMELINE_ACK' ||
    now === 'UNDER_28_DAYS_BLOCKED';
  return close ? { date, daysLeft: daysUntilCeremony(date) } : null;
}

/**
 * Called as a case is marked paid, before it is saved: a close ceremony makes
 * the case High priority (an Urgent case stays Urgent), and the payment time
 * is recorded. Returns the ceremony when the case manager must be told.
 */
export function applyPaymentPriority(c: any, now = new Date()) {
  if (!c.paidAt) c.paidAt = now;
  const ceremony = closeCeremonyOf(c);
  if (ceremony && c.priority !== 'URGENT') c.priority = 'HIGH';
  return ceremony;
}
