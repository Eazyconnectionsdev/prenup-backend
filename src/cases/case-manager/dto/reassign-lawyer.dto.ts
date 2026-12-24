import { IsIn, IsMongoId, IsNotEmpty, IsString, MaxLength } from 'class-validator';

/** Replace one partner's lawyer; the other partner's side is not touched. */
export class ReassignLawyerDto {
  @IsIn(['P1', 'P2'])
  side!: 'P1' | 'P2';

  @IsMongoId()
  lawyerId!: string;

  /** Required: the partner is emailed it, and it is kept in the history. */
  @IsString()
  @IsNotEmpty({ message: 'Please give a reason for changing the lawyer.' })
  @MaxLength(1000)
  reason!: string;
}
