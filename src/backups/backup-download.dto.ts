import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

/** The admin's own password, entered again for each download. */
export class BackupDownloadDto {
  @IsString()
  @IsNotEmpty({ message: 'Enter your password' })
  @MaxLength(200)
  password: string;
}
