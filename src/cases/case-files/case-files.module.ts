import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { S3Module } from '../../s3/s3.module';
import { User, UserSchema } from '../../users/schemas/user.schema';
import { Case, CaseSchema } from '../schemas/case.schema';
import { CaseDocumentEntity, CaseDocumentSchema } from '../schemas/case_documents.schema';
import { Lawyer, LawyerSchema } from '../schemas/lawyer.schema';
import { CaseFilesService } from './case-files.service';

@Module({
  imports: [
    S3Module,
    MongooseModule.forFeature([
      { name: CaseDocumentEntity.name, schema: CaseDocumentSchema },
      { name: Case.name, schema: CaseSchema },
      { name: User.name, schema: UserSchema },
      { name: Lawyer.name, schema: LawyerSchema },
    ]),
  ],
  providers: [CaseFilesService],
  exports: [CaseFilesService],
})
export class CaseFilesModule {}
