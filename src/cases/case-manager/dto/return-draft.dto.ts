import {
  IsArray,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

/**
 * Returning a case to the couple. The case manager writes a separate note for
 * each partner; each partner is shown and emailed only their own. At least
 * one note (or, from older screens, a single `reason` for both) is required --
 * CaseManagerService.returnToDraft checks that.
 */
export class ReturnDraftDto {
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  reason?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  p1Note?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  p2Note?: string;

  @IsOptional()
  @IsArray()
  attachments?: string[];
}