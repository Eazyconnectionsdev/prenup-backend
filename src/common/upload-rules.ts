import { BadRequestException } from '@nestjs/common';
import * as path from 'path';

/**
 * Multer options for one uploaded file: a size limit, and only the listed file
 * extensions. Over the size the request is refused with 413 before the file
 * is read in full; a wrong type is refused with 400.
 */
export function uploadRules(maxBytes: number, extensions: string[], kind: string) {
  const allowed = extensions.map((e) => e.toLowerCase());
  return {
    limits: { fileSize: maxBytes, files: 1 },
    fileFilter: (
      _req: unknown,
      file: { originalname?: string },
      done: (error: Error | null, accept: boolean) => void,
    ) => {
      const ext = path.extname(file.originalname ?? '').toLowerCase();
      if (allowed.includes(ext)) return done(null, true);
      done(new BadRequestException(`Unsupported file type. Upload ${kind}.`), false);
    },
  };
}

/**
 * The edited agreement a lawyer checks back in: a Word (.docx) file of up to
 * 50 MB, the same as the website allows.
 */
export const MAX_AGREEMENT_BYTES = 50 * 1024 * 1024;
export const CHECKIN_UPLOAD = uploadRules(MAX_AGREEMENT_BYTES, ['.docx'], 'a Word (.docx) document');

/** An agreement version uploaded by a case manager or lawyer. */
export const AGREEMENT_UPLOAD = uploadRules(MAX_AGREEMENT_BYTES, ['.docx', '.doc', '.pdf'], 'a Word document or PDF');

/** A lawyer's photo, as on the admin and "my profile" photo uploads. */
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
export const PHOTO_UPLOAD = uploadRules(MAX_PHOTO_BYTES, ['.png', '.jpg', '.jpeg', '.webp'], 'a PNG, JPG or WebP image');
