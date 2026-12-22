import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsInt,
  IsNumber,
  Max,
  Min,
  IsIn,
  IsMongoId,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { IsValidPhone } from '../../common/is-valid-phone.decorator';
import {
  CONSULTATION_METHODS,
  FEE_BASES,
  INITIAL_CONSULTATIONS,
  LAWYER_PRACTISING_STATUSES,
  LAWYER_STATUSES,
  PREFERRED_CONTACT_METHODS,
  VAT_OVERRIDES,
  VAT_TREATMENTS,
} from '../schemas/lawyer.schema';
import { RequiredText } from './create-company.dto';

// A blank <select> or password box arrives as an empty string.
const isFilled = (_: unknown, value: unknown) => value !== undefined && value !== null && value !== '';

/**
 * Used for both creating and editing a lawyer (edit sends the full form).
 * The password is required to create an account; on edit, leaving it blank
 * keeps the current one (the service enforces that rule).
 */
export class CreateLawyerDto {
  // ── A. Personal details ────────────────────────────────────────────────────
  @RequiredText(100)
  firstName: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  middleName?: string;

  @RequiredText(100)
  lastName: string;

  // ── B. Company association and role ────────────────────────────────────────
  @IsMongoId()
  company: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  officeBranch?: string;

  @RequiredText(150)
  jobTitle: string;

  @IsIn(LAWYER_STATUSES as readonly string[])
  lawyerStatus: string;

  // ── C. Professional details ────────────────────────────────────────────────
  @IsOptional()
  @IsString()
  @MaxLength(200)
  regulatoryBody?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  registrationNumber?: string;

  @ValidateIf(isFilled)
  @IsIn(LAWYER_PRACTISING_STATUSES as readonly string[])
  practisingStatus?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  jurisdiction?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  qualifications?: string;

  /** Shown to clients in the "lawyer assigned" email. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  priceText?: string;

  // ── Public profile & professional experience ─────────────────────────────
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  biography?: string;

  /** Public profile page or website. */
  @IsOptional()
  @IsString()
  @MaxLength(300)
  profileLink?: string;

  @ValidateIf(isFilled)
  @IsInt({ message: 'Total legal experience must be a whole number of years' })
  @Min(0)
  @Max(80)
  totalExperienceYears?: number | null;

  @ValidateIf(isFilled)
  @IsInt({ message: 'Family law experience must be a whole number of years' })
  @Min(0)
  @Max(80)
  familyLawExperienceYears?: number | null;

  @ValidateIf(isFilled)
  @IsInt({ message: 'Prenuptial / postnuptial experience must be a whole number of years' })
  @Min(0)
  @Max(80)
  prenupExperienceYears?: number | null;

  // Suggestions are offered, but a firm may list its own.
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  specialisations?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  languages?: string;

  @IsOptional()
  @IsArray()
  @IsIn(CONSULTATION_METHODS as readonly string[], { each: true })
  consultationMethods?: string[];

  // ── Fees & pricing ────────────────────────────────────────────────────────
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Enter the legal advice fee in pounds' })
  @Min(0)
  @Max(100000)
  hourlyFee: number;

  @IsIn(FEE_BASES as readonly string[], { message: 'Fee basis must be per hour or fixed fee' })
  feeBasis: string;

  @IsOptional()
  @IsBoolean()
  feeIncludesVat?: boolean;

  @IsIn(VAT_TREATMENTS as readonly string[], { message: 'Choose how VAT applies to this lawyer' })
  vatTreatment: string;

  @ValidateIf((o) => o.vatTreatment === 'override')
  @IsIn(VAT_OVERRIDES as readonly string[], { message: 'Choose whether this lawyer charges VAT' })
  vatOverride?: string;

  @ValidateIf(isFilled)
  @IsIn(INITIAL_CONSULTATIONS as readonly string[])
  initialConsultation?: string;

  @ValidateIf((o) => o.initialConsultation === 'paid')
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Enter the initial consultation fee in pounds' })
  @Min(0)
  @Max(100000)
  initialConsultationFee?: number | null;

  @ValidateIf(isFilled)
  @IsInt({ message: 'Consultation duration must be a whole number of minutes' })
  @Min(5)
  @Max(600)
  consultationDurationMinutes?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  additionalFeeInfo?: string;

  // ── Client contact details ────────────────────────────────────────────────
  @RequiredText(100)
  clientContactFirstName: string;

  @RequiredText(100)
  clientContactLastName: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  clientContactJobTitle?: string;

  @IsEmail({}, { message: 'Enter a valid client contact email address' })
  @MaxLength(254)
  clientContactEmail: string;

  // Required when clients are asked to telephone.
  @ValidateIf((o) => o.clientContactPreferredMethod === 'Telephone' || isFilled(o, o.clientContactPhone))
  @RequiredText(30)
  @IsValidPhone()
  clientContactPhone?: string;

  @IsIn(PREFERRED_CONTACT_METHODS as readonly string[], { message: 'Preferred contact method must be Email or Telephone' })
  clientContactPreferredMethod: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  clientContactAvailability?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  clientContactInstructions?: string;

  // ── D. Contact details ─────────────────────────────────────────────────────
  @IsEmail()
  @MaxLength(254)
  workEmail: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  @IsValidPhone()
  workPhone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  @IsValidPhone()
  mobilePhone?: string;

  // ── E. Portal account ──────────────────────────────────────────────────────
  @IsIn(LAWYER_STATUSES as readonly string[])
  accountStatus: string;

  @IsOptional()
  @IsBoolean()
  sendWelcomeEmail?: boolean;

  @ValidateIf(isFilled)
  @IsString()
  @MinLength(8)
  @MaxLength(72) // bcrypt ignores everything past 72 bytes
  password?: string;

  // ── G. Internal administration ─────────────────────────────────────────────
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  internalNotes?: string;
}
