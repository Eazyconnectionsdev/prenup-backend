import { Transform } from 'class-transformer';
import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

/** A message to the lawyer acting for one partner, sent to them by email. */
export class LawyerMessageDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty({ message: 'Please write a message first' })
  @MaxLength(2000, { message: 'The message can be up to 2000 characters' })
  message!: string;

  /** Whose lawyer. Staff only: a partner always writes to their own. */
  @IsOptional()
  @IsIn(['P1', 'P2'])
  side?: 'P1' | 'P2';
}
