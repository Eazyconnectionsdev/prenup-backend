import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AdminErrorLogController, ClientErrorController } from './error-log.controller';
import { ErrorLogService } from './error-log.service';
import { ErrorLog, ErrorLogSchema } from './schemas/error-log.schema';

// Global so the exception filter (created in main.ts) and any service can
// record an error.
@Global()
@Module({
  imports: [MongooseModule.forFeature([{ name: ErrorLog.name, schema: ErrorLogSchema }])],
  controllers: [ClientErrorController, AdminErrorLogController],
  providers: [ErrorLogService],
  exports: [ErrorLogService],
})
export class ErrorLogModule {}
