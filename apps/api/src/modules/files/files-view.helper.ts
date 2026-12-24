import {
  attachmentPreviewKind,
  ErrorCode,
  isPdfDerivativeCandidate,
  type FileViewResponse,
} from '@nodus/contracts';

import {
  DOCUMENT_URL_TTL_SECONDS,
  type SignedUrlService,
} from '../../core/crypto/signed-url.service.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { DerivativesRepository } from './derivatives/derivatives.repository.js';
import type { OfficeSessionService } from './office/office-session.service.js';

/**
 * Собирает авторизованный ответ `GET /api/v1/files/:id/view` (#1833):
 * проверяет доступ через `OfficeSessionService.resolveAccess`, блокирует заражённые файлы (410),
 * подписывает URL с коротким TTL и версией `?v=N` (SEC-07) и прикладывает `pdfUrl` при готовом деривате.
 */
export async function buildAuthorizedFileView(
  deps: {
    officeSession?: OfficeSessionService;
    derivatives: DerivativesRepository;
    signedUrls: SignedUrlService;
  },
  fileId: string,
  userId: string,
): Promise<FileViewResponse> {
  if (!deps.officeSession) {
    throw DomainException.notFound('File not found');
  }
  const { file } = await deps.officeSession.resolveAccess(fileId, userId);
  if (file.scanStatus === 'infected') {
    throw new DomainException(ErrorCode.FILE_QUARANTINED, 'File is quarantined', undefined, 410);
  }
  const previewKind = attachmentPreviewKind(file.name, file.mime);
  let pdfUrl: string | null = null;
  if (previewKind === 'office' && isPdfDerivativeCandidate(file.name)) {
    const pdfDerivative = await deps.derivatives.find(file.id, file.version, 'pdf');
    if (pdfDerivative?.status === 'ready') {
      pdfUrl = deps.signedUrls.fileDerivativeUrl(file.id, 'pdf');
    }
  }
  const url = deps.signedUrls.fileContentUrl(file.id, {
    version: file.version,
    ttlSeconds: DOCUMENT_URL_TTL_SECONDS,
  });
  return {
    id: file.id,
    name: file.name,
    mime: file.mime,
    size: Number(file.size),
    url,
    previewKind,
    ...(pdfUrl ? { pdfUrl } : {}),
  };
}
