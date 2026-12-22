// How a solicitor's advice fee reads to clients, VAT included or not.
// Mirrors lib/lawyerFees.ts in the frontend: keep the two in step.

/** UK standard rate. */
export const VAT_RATE = 0.2;

export type VatApplies = 'charged' | 'not_charged' | 'pending';

interface FeeLawyer {
  hourlyFee?: number | null;
  feeBasis?: string | null;
  feeIncludesVat?: boolean | null;
  vatTreatment?: string | null;
  vatOverride?: string | null;
  priceText?: string | null;
  company?: unknown;
}

const gbp = (n: number) =>
  `£${n.toLocaleString('en-GB', {
    minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Whether VAT is added: an authorised override on the lawyer wins, otherwise
 * the firm's registration. A firm that is not VAT registered charges no VAT;
 * that is not the same as being VAT exempt, so it is never called exempt.
 */
export function vatAppliesFor(lawyer: FeeLawyer): VatApplies {
  if (lawyer.vatTreatment === 'override' && lawyer.vatOverride) {
    return lawyer.vatOverride === 'vat_charged' ? 'charged' : 'not_charged';
  }
  const status =
    lawyer.company && typeof lawyer.company === 'object'
      ? (lawyer.company as { vatStatus?: string }).vatStatus
      : undefined;
  if (status === 'registered') return 'charged';
  if (status === 'not_registered') return 'not_charged';
  return 'pending';
}

/**
 * The fee as a client reads it, e.g. "£350 per hour + VAT (£420 including
 * VAT)", or the older free-text price when no fee has been entered.
 */
export function describeLawyerFee(lawyer: FeeLawyer): string | null {
  const fee = typeof lawyer.hourlyFee === 'number' ? lawyer.hourlyFee : null;
  if (fee === null) return lawyer.priceText?.trim() || null;

  const basis = lawyer.feeBasis === 'fixed' ? 'fixed fee' : 'per hour';
  switch (vatAppliesFor(lawyer)) {
    case 'charged':
      return lawyer.feeIncludesVat
        ? `${gbp(fee)} ${basis}, VAT included (${gbp(round2(fee / (1 + VAT_RATE)))} + VAT)`
        : `${gbp(fee)} ${basis} + VAT (${gbp(round2(fee * (1 + VAT_RATE)))} including VAT)`;
    case 'not_charged':
      return `${gbp(fee)} ${basis}, no VAT charged`;
    default:
      return `${gbp(fee)} ${basis} (VAT status pending confirmation)`;
  }
}
