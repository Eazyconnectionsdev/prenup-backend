import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module';
import { BackupDownloadService } from './backup-download.service';
import { BackupController } from './backup.controller';
import { BackupService } from './backup.service';

@Module({
  imports: [UsersModule],
  controllers: [BackupController],
  providers: [BackupService, BackupDownloadService],
})
export class BackupModule {}
