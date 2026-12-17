// src/case-manager/schemas/case-document.schema.ts

import {
  Prop,
  Schema,
  SchemaFactory,
} from '@nestjs/mongoose';

import {
  Document,
  Types,
} from 'mongoose';

export type CaseDocumentEntityDocument =
  CaseDocumentEntity & Document;

export enum DocumentCategory {
  APPROVAL_EMAIL = 'APPROVAL_EMAIL',
  QUESTIONNAIRE = 'QUESTIONNAIRE',
  LEGAL_DOCUMENT = 'LEGAL_DOCUMENT',
  EXECUTION_PACK = 'EXECUTION_PACK',
  CM_ATTACHMENT = 'CM_ATTACHMENT',
  COUPLE_CONFIRMATION = 'COUPLE_CONFIRMATION',
  ILA_EVIDENCE = 'ILA_EVIDENCE',
  FINAL_CONFIRMATION = 'FINAL_CONFIRMATION',
  OTHER = 'OTHER',
}

@Schema({
  timestamps: true,
  collection: 'case_documents',
})
export class CaseDocumentEntity {
  @Prop({
    type: Types.ObjectId,
    ref: 'Case',
    required: true,
  })
  caseId!: Types.ObjectId;

  @Prop({
    required: true,
  })
  fileName!: string;

  @Prop({
    required: true,
  })
  originalName!: string;

  @Prop()
  mimeType?: string;

  @Prop()
  fileSize?: number;

  // Where the file is in S3 (CaseFilesService). Missing on uploads made
  // before files were kept.
  @Prop({ type: String, select: false })
  fileKey?: string;

  // The partner the file is about; null for the case as a whole.
  @Prop({ type: String, enum: ['P1', 'P2', null], default: null })
  side?: 'P1' | 'P2' | null;

  // Older records only: the file's name, never a working link.
  @Prop()
  fileUrl?: string;

  @Prop({
    enum: Object.values(
      DocumentCategory,
    ),
    default: DocumentCategory.OTHER,
  })
  category!: DocumentCategory;

  @Prop()
  notes?: string;

  @Prop({
    type: Types.ObjectId,
    ref: 'User',
    required: true,
  })
  uploadedBy!: Types.ObjectId;
}

export const CaseDocumentSchema =
  SchemaFactory.createForClass(
    CaseDocumentEntity,
  );