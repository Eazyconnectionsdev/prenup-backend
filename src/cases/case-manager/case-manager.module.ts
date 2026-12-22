// src/case-manager/case-manager.module.ts

import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import {
  Case,
  CaseSchema,
} from '../../cases/schemas/case.schema';

import {
  Lawyer,
  LawyerSchema,
} from '../../cases/schemas/lawyer.schema';

import {
  CaseManagerNote,
  CaseManagerNoteSchema,
} from '../../cases/schemas/case_manager_notes.schema';

import {
  CaseVersion,
  CaseVersionSchema,
} from '../../cases/schemas/case_versions.schema';

import {
  CaseTimeline,
  CaseTimelineSchema,
} from '../../cases/schemas/case_timeline.schema';

import {
  CaseAuditLog,
  CaseAuditLogSchema,
} from '../../cases/schemas/case_audit_logs.schema';

import {
  AgreementVersion,
  AgreementVersionSchema,
  LEGACY_AGREEMENT_VERSION_MODEL,
} from '../../cases/schemas/agreement_versions.schema';

import {
  CaseChangeSet,
  CaseChangeSetSchema,
} from '../../cases/schemas/case_changesets.schema';
import { CaseFilesModule } from '../case-files/case-files.module';
import { MailModule } from '../../mail/mail.module';
import { AgreementModule } from '../../agreement/agreement.module';
import { CaseManagerController } from './case-manager.controller';
import { CaseManagerService } from './case-manager.service';
import { CaseAutoArchiveService } from './case-auto-archive.service';
import { CaseInactivityReminderService } from './case-inactivity-reminder.service';
import { UnassignedCaseAlertService } from './unassigned-case-alert.service';

@Module({
  imports: [
    CaseFilesModule,
    MailModule,
    AgreementModule,
    MongooseModule.forFeature([
      
      {
        name: Case.name,
        schema: CaseSchema,
      },
      {
        name: Lawyer.name,
        schema: LawyerSchema,
      },

      {
        name: CaseManagerNote.name,
        schema: CaseManagerNoteSchema,
      },

      {
        name: CaseVersion.name,
        schema: CaseVersionSchema,
      },

      {
        name: CaseTimeline.name,
        schema: CaseTimelineSchema,
      },

      {
        name: CaseAuditLog.name,
        schema: CaseAuditLogSchema,
      },

      {
        name: LEGACY_AGREEMENT_VERSION_MODEL,
        schema: AgreementVersionSchema,
      },

      {
        name: CaseChangeSet.name,
        schema: CaseChangeSetSchema,
      },
    ]),
  ],

  controllers: [
    CaseManagerController,
  ],

  providers: [
    CaseManagerService,
    CaseAutoArchiveService,
    CaseInactivityReminderService,
    UnassignedCaseAlertService,
  ],

  exports: [
    CaseManagerService,
    CaseAutoArchiveService,
    CaseInactivityReminderService,
    UnassignedCaseAlertService,
  ],
})
export class CaseManagerModule {}