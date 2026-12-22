import {
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class RequestCoupleApprovalDto {
  /** Shown to both partners in the email, as a message from the case manager. */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  emailMessage?: string;
}
