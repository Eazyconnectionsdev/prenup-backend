import { IsIn, IsNotEmpty, IsString, MaxLength } from 'class-validator';

/**
 * Reset one partner's solicitor selection, or reopen their pre-lawyer
 * questionnaire. The reason is required: the partner is emailed it, and it is
 * kept in the case's history.
 */
export class IlaResetDto {
  @IsIn(['P1', 'P2'])
  side!: 'P1' | 'P2';

  @IsString()
  @IsNotEmpty({ message: 'Please give a reason.' })
  @MaxLength(1000)
  reason!: string;
}
