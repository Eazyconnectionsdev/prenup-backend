import { IsIn, IsMongoId, IsOptional, IsString, MaxLength } from 'class-validator';

/** Replace one partner's lawyer; the other partner's side is not touched. */
export class ReassignLawyerDto {
  @IsIn(['P1', 'P2'])
  side!: 'P1' | 'P2';

  @IsMongoId()
  lawyerId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;
}
