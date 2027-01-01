// Shared checks for private document uploads. The bytes were already verified as JPG, PNG or PDF
// by the storage engine (s3-multer-storage.ts) before a service sees them.
import { BadRequestException } from '@nestjs/common';
import { safeFileName } from '../../offers/payment-evidence.util';

export type StoredFile = { filename?: string; originalname?: string; mimetype?: string; size?: number };
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

export function documentData(file: StoredFile | undefined) {
  if (!file?.filename) throw new BadRequestException('Attach a document (JPG, PNG or PDF, up to 10 MB).');
  if ((file.size ?? 0) > MAX_DOCUMENT_BYTES) throw new BadRequestException('Each file must be 10 MB or smaller.');
  return { s3Key: file.filename, fileName: safeFileName(file.originalname), mimeType: file.mimetype || 'application/octet-stream', sizeBytes: file.size ?? 0 };
}
