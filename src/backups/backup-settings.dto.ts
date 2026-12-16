import { IsIn, IsInt, Max, Min } from 'class-validator';

export const BACKUP_SCHEDULES = ['weekly', 'daily', 'off'] as const;
export type BackupSchedule = (typeof BACKUP_SCHEDULES)[number];

export const MAX_BACKUPS_KEPT = 30;

/** Set by an admin on Admin -> Backups. */
export class BackupSettingsDto {
  @IsIn(BACKUP_SCHEDULES)
  schedule!: BackupSchedule;

  @IsInt()
  @Min(1)
  @Max(MAX_BACKUPS_KEPT)
  keep!: number;
}
