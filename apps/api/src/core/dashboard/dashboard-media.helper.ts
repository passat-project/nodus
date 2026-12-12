import {
  ErrorCode,
  REPORT_LIMITS,
  getDashboardWidgets,
  normalizeDashboardDocument,
  type DashboardDocument,
} from '@nodus/contracts';

import type { TransactionClient } from '../database/transaction-runner.js';
import { DomainException } from '../errors/domain-exception.js';

/** Допустимые MIME-типы изображений в медиа-виджетах дашбордов и отчётов (без SVG ради XSS). */
export const DASHBOARD_MEDIA_ALLOWED_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

/** Максимальный размер одного загружаемого изображения и лимит файлов на один документ из контракта. */
export const DASHBOARD_MEDIA_MAX_BYTES = REPORT_LIMITS.mediaMaxFileBytes;
export const DASHBOARD_MEDIA_MAX_FILES_PER_DOC = REPORT_LIMITS.maxMediaFilesPerDashboard;

/** Валидирует MIME и размер загружаемой картинки для Главной и отчётов. */
export function assertDashboardMediaInput(mime: string, size: number): void {
  if (!DASHBOARD_MEDIA_ALLOWED_MIMES.has(mime.toLowerCase())) {
    throw new DomainException(
      ErrorCode.REPORT_MEDIA_INVALID_TYPE,
      'Допускаются только изображения PNG, JPEG, WebP или GIF',
    );
  }
  if (size > DASHBOARD_MEDIA_MAX_BYTES) {
    const maxMb = Math.round(DASHBOARD_MEDIA_MAX_BYTES / (1024 * 1024));
    throw new DomainException(
      ErrorCode.REPORT_MEDIA_TOO_LARGE,
      `Размер изображения превышает ${maxMb} МБ`,
      { maxBytes: DASHBOARD_MEDIA_MAX_BYTES },
      413,
    );
  }
}

/** Извлекает уникальные `fileId` всех медиа-виджетов `source: 'file'` документа. */
export function extractDashboardMediaFileIds(document: DashboardDocument): Set<string> {
  const normalized = normalizeDashboardDocument(document);
  const ids = new Set<string>();
  for (const page of normalized.pages) {
    for (const widget of page.widgets) {
      if (widget.kind !== 'media') continue;
      for (const item of widget.items) {
        if (item.source === 'file') ids.add(item.fileId);
      }
    }
  }
  // Для обратной совместимости также проверяем активную страницу через хелпер.
  for (const widget of getDashboardWidgets(normalized)) {
    if (widget.kind === 'media') {
      for (const item of widget.items) {
        if (item.source === 'file') ids.add(item.fileId);
      }
    }
  }
  return ids;
}

/**
 * Синхронно очищает отвязанные записи `report_files` для `(ownerScope, ownerId)`
 * после сохранения документа (C7) и возвращает `fileId`, у которых не осталось ни одной
 * ссылки в `report_files` (кандидаты на best-effort удаление из `FILE_STORAGE` после коммита).
 */
export async function pruneOrphanedReportFiles(
  tx: TransactionClient,
  ownerScope: 'home' | 'report',
  ownerId: string,
  referencedFileIds: ReadonlySet<string>,
): Promise<string[]> {
  const existing = await tx.reportFile.findMany({
    where: { ownerScope, ownerId },
    select: { fileId: true },
  });
  const removedIds = existing
    .map((row) => row.fileId)
    .filter((fileId) => !referencedFileIds.has(fileId));
  if (removedIds.length === 0) return [];

  await tx.reportFile.deleteMany({
    where: { ownerScope, ownerId, fileId: { in: removedIds } },
  });

  // Проверяем reference count оставшихся ссылок (например, скопированный отчёт).
  const stillReferenced = await tx.reportFile.findMany({
    where: { fileId: { in: removedIds } },
    select: { fileId: true },
    distinct: ['fileId'],
  });
  const keepSet = new Set(stillReferenced.map((r) => r.fileId));
  return removedIds.filter((id) => !keepSet.has(id));
}

/**
 * Копирует привязки `report_files` при дублировании отчёта или копировании Главной (C7):
 * `skipDuplicates: true` и композитный ключ исключают ошибки уникальности.
 */
export async function cloneReportFileBindings(
  tx: TransactionClient,
  fromScope: 'home' | 'report',
  fromOwnerId: string,
  toOwnerId: string,
  actorId: string,
): Promise<void> {
  const rows = await tx.reportFile.findMany({
    where: { ownerScope: fromScope, ownerId: fromOwnerId },
    select: { fileId: true },
  });
  if (rows.length === 0) return;
  await tx.reportFile.createMany({
    data: rows.map((row) => ({
      ownerScope: 'report',
      ownerId: toOwnerId,
      fileId: row.fileId,
      uploadedById: actorId,
    })),
    skipDuplicates: true,
  });
}
