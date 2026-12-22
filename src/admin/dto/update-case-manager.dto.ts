import { IsEmail, IsOptional, IsString, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { IsValidPhone } from '../../common/is-valid-phone.decorator';

/** An admin edits a case manager's account. Only the fields sent change. */
export class UpdateCaseManagerDto {
  @IsOptional()
  @IsString()
  @MinLength(1, { message: 'First name cannot be empty' })
  @MaxLength(100)
  firstName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  lastName?: string;

  /** The login email. */
  @IsOptional()
  @IsEmail({}, { message: 'Enter a valid email address' })
  email?: string;

  /** An empty string clears it. */
  @IsOptional()
  @IsString()
  @ValidateIf((o) => typeof o.phone === 'string' && o.phone.trim() !== '')
  @IsValidPhone()
  phone?: string;

  /** A new password, when the admin sets one. */
  @IsOptional()
  @IsString()
  @MinLength(8, { message: 'The password must be at least 8 characters' })
  @MaxLength(128)
  password?: string;

  /** "England, Wales" or ["England", "Wales"]. */
  @IsOptional()
  jurisdiction?: string | string[];
}
