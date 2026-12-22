import { BadRequestException } from '@nestjs/common';
import type { Model } from 'mongoose';

/** The firm (company) a lawyer belongs to, as an id string; '' when unknown. */
export function firmIdOf(lawyer: any): string {
  const company = lawyer?.company;
  if (!company) return '';
  return String(company._id ?? company);
}

/**
 * Each partner must get independent legal advice, so the two partners'
 * solicitors must be at different firms (not only different people).
 * Throws a 400 with `message` when `lawyer` is at the same firm as the other
 * partner's solicitor. Choosing the very same solicitor is refused by the
 * callers with their own message.
 */
export async function assertDifferentFirm(
  lawyers: Model<any>,
  lawyer: any,
  otherLawyerId: string | null | undefined,
  message: string,
): Promise<void> {
  if (!otherLawyerId || String(lawyer?._id) === String(otherLawyerId)) return;
  const firm = firmIdOf(lawyer);
  if (!firm) return;
  const other = await lawyers.findById(otherLawyerId).select('company').lean().exec();
  if (other && firmIdOf(other) === firm) throw new BadRequestException(message);
}

export const SAME_FIRM_FOR_COUPLE =
  "Your partner's solicitor is at this firm. Each of you must instruct a solicitor from a different firm, so that your legal advice is independent.";

/** A partner chooses one solicitor, once; the case manager can change it. */
export const LAWYER_CHOICE_FINAL =
  'You have already chosen your solicitor, and that choice is final. If you need a different solicitor, please contact your case manager.';

export const SAME_FIRM_FOR_STAFF =
  "This lawyer is at the same firm as the other partner's lawyer. Each partner needs a lawyer from a different firm.";
