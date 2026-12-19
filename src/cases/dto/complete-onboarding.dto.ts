import { Equals, IsBoolean, IsIn, IsOptional, Matches } from 'class-validator';
import { AGREEMENT_TYPES } from '../schemas/case.schema';

export class CompleteOnboardingDto {
  @IsIn(AGREEMENT_TYPES, { message: 'Select a valid agreement type' })
  agreementType!: string;

  // Both confirmations are mandatory on the onboarding screen.
  @Equals(true, { message: 'You must confirm you reside in the UK' })
  residesInUK!: boolean;

  // The planned ceremony date (YYYY-MM-DD), asked for the prenup services.
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Enter the ceremony date as YYYY-MM-DD' })
  ceremonyDate?: string;

  // "I understand and would like to continue", for a ceremony 29-35 days away.
  @IsOptional()
  @IsBoolean()
  ceremonyTimingAcknowledged?: boolean;
}
