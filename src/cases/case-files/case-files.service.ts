import { BadRequestException, Injectable, Logger, NotFoundException, StreamableFile } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'crypto';
import type { Response } from 'express';
import { Model, Types, isValidObjectId } from 'mongoose';
import * as path from 'path';
import { S3Service } from '../../common/s3.service';
import { User } from '../../users/schemas/user.schema';
import { CASE_LAWYER_FIELDS, LawyerSide, isStaffRole, lawyerSidesFor } from '../case-access.util';
import { Case } from '../schemas/case.schema';
import { CaseDocumentEntity, DocumentCategory } from '../schemas/case_documents.schema';
import { Lawyer } from '../schemas/lawyer.schema';

export const MAX_CASE_FILE_BYTES = 10 * 1024 * 1024;

// The stored content type comes from here, not from what the browser claims.
const FILE_TYPES: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};

/** A completed step rests on these, so they cannot be deleted on their own. */
const EVIDENCE = [
  DocumentCategory.COUPLE_CONFIRMATION,
  DocumentCategory.ILA_EVIDENCE,
  DocumentCategory.FINAL_CONFIRMATION,
];

/** Multer reads the name as Latin-1, which garbles accents sent as UTF-8. */
function uploadedName(name: string): string {
  const utf8 = Buffer.from(name, 'latin1').toString('utf8');
  return /[^\u0000-\u00ff]/.test(name) || utf8.includes('\ufffd') ? name : utf8;
}

type Actor = { id?: any; _id?: any; role?: string };

/**
 * The files attached to a case: the case manager's confirmations and
 * attachments, and the lawyers' ILA and final confirmation evidence. The file
 * is in S3 and its record in case_documents.
 *
 * Staff see every file. A lawyer sees only the files of the partner they act
 * for, so one partner's legal advice is not shown to the other's lawyer.
 */
@Injectable()
export class CaseFilesService {
  private readonly logger = new Logger(CaseFilesService.name);

  constructor(
    @InjectModel(CaseDocumentEntity.name) private readonly documents: Model<CaseDocumentEntity>,
    @InjectModel(Case.name) private readonly cases: Model<Case>,
    @InjectModel(User.name) private readonly users: Model<User>,
    @InjectModel(Lawyer.name) private readonly lawyers: Model<Lawyer>,
    private readonly s3: S3Service,
  ) {}

  async store(
    caseId: string,
    file: Express.Multer.File | undefined,
    userId: string,
    about: { category?: DocumentCategory; side?: LawyerSide | null } = {},
  ) {
    if (!file?.buffer?.length) throw new BadRequestException('Choose a file to upload.');
    if (file.size > MAX_CASE_FILE_BYTES) throw new BadRequestException('File is larger than 10 MB.');
    const originalName = path.basename(uploadedName(file.originalname)).slice(0, 200);
    const mimeType = FILE_TYPES[path.extname(originalName).toLowerCase()];
    if (!mimeType) {
      throw new BadRequestException('Unsupported file type. Upload a PDF, Word document, PNG or JPG.');
    }
    if (!isValidObjectId(caseId) || !(await this.cases.exists({ _id: caseId }))) {
      throw new NotFoundException('Case not found');
    }

    const safeName = originalName.replace(/[^a-zA-Z0-9._-]/g, '_');
    const fileKey = `case-documents/${caseId}/${randomUUID()}-${safeName}`;
    await this.s3.putToBucket(file.buffer, fileKey, mimeType);
    try {
      return await this.documents.create({
        caseId: new Types.ObjectId(caseId),
        fileName: safeName,
        originalName,
        mimeType,
        fileSize: file.size,
        fileKey,
        category: about.category ?? DocumentCategory.OTHER,
        side: about.side ?? null,
        uploadedBy: new Types.ObjectId(String(userId)),
      });
    } catch (err) {
      // No record, so nothing would ever lead back to the file.
      await this.s3.deleteFromBucket(fileKey).catch(() => undefined);
      throw err;
    }
  }

  async list(caseId: string, actor: Actor) {
    const rows: any[] = await this.documents
      .find(await this.visibleTo(caseId, actor))
      .select('+fileKey')
      .sort({ createdAt: -1 })
      .populate('uploadedBy', 'firstName lastName role')
      .lean()
      .exec();
    // `stored` is false for uploads made before files were kept: only their
    // name was recorded.
    return rows.map(({ fileKey, fileUrl, ...row }) => ({ ...row, stored: Boolean(fileKey) }));
  }

  async open(caseId: string, documentId: string, actor: Actor) {
    const doc = await this.find(caseId, documentId, actor);
    if (!doc.fileKey) {
      throw new NotFoundException('This file was not kept when it was uploaded. Please upload it again.');
    }
    return {
      buffer: await this.s3.getFromBucket(doc.fileKey),
      fileName: doc.originalName as string,
      mimeType: (doc.mimeType as string) || 'application/octet-stream',
    };
  }

  /** Returns the deleted record. */
  async remove(caseId: string, documentId: string, actor: Actor) {
    const doc = await this.find(caseId, documentId, actor);
    if (EVIDENCE.includes(doc.category)) {
      throw new BadRequestException('This file is the evidence for a completed step and cannot be deleted.');
    }
    await this.documents.deleteOne({ _id: doc._id }).exec();
    if (doc.fileKey) {
      await this.s3
        .deleteFromBucket(doc.fileKey)
        .catch((err) => this.logger.warn(`Could not delete ${doc.fileKey} from S3: ${err?.message}`));
    }
    return doc;
  }

  private async find(caseId: string, documentId: string, actor: Actor): Promise<any> {
    if (!isValidObjectId(documentId)) throw new NotFoundException('Document not found');
    const doc = await this.documents
      .findOne({ $and: [{ _id: documentId }, await this.visibleTo(caseId, actor)] })
      .select('+fileKey')
      .lean()
      .exec();
    if (!doc) throw new NotFoundException('Document not found');
    return doc;
  }

  private async visibleTo(caseId: string, actor: Actor): Promise<Record<string, any>> {
    if (!isValidObjectId(caseId)) throw new NotFoundException('Case not found');
    const ofCase = { caseId: new Types.ObjectId(caseId) };
    if (isStaffRole(actor.role)) return ofCase;
    const c: any = await this.cases.findById(caseId).select(CASE_LAWYER_FIELDS).lean().exec();
    if (!c) throw new NotFoundException('Case not found');
    const sides = await lawyerSidesFor({ user: this.users, lawyer: this.lawyers }, c, actor);
    return { ...ofCase, side: { $in: [...sides] } };
  }
}

/** Sends a stored file as a download. */
export function sendCaseFile(
  res: Response,
  file: { buffer: Buffer; fileName: string; mimeType: string },
): StreamableFile {
  res.set({
    'Content-Type': file.mimeType,
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  });
  return new StreamableFile(file.buffer);
}
