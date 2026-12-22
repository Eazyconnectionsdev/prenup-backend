import { Transform } from 'class-transformer';
import { IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * A partner choosing their solicitor. The note introducing them goes to the
 * lawyer in the same email that tells them they were chosen.
 */
export class SelectLawyerDto {
  @IsString()
  lawyerId!: string;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(2000, { message: 'The message can be up to 2000 characters' })
  message?: string;
}
