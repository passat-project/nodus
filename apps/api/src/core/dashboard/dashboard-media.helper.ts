import { Readable } from 'node:stream';
import sharp from 'sharp';
import {
  ErrorCode,
  REPORT_LIMITS,
  getDashboardWidgets,
  normalizeDashboardDocument,
  type DashboardDocument,
} from '@nodus/contracts';

import type { SignedUrlService } from '../crypto/signed-url.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { TransactionClient } from '../database/transaction-runner.js';
import { DomainException } from '../errors/domain-exception.js';
import { runWithSharpSlot } from '../media/sharp-limiter.js';

/** Допустимые MIME-типы изображений в медиа-виджетах дашбордов и отчётов (без SVG ради XSS). */
export const DASHBOARD_MEDIA_ALLOWED_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

/** Форматы sharp, допустимые для медиа-виджетов, и их канонические MIME-типы. */
const SHARP_FORMAT_TO_MIME: Record<string, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

/** Максимальное число пикселей входного изображения (защита от decompression bomb). */
const DASHBOARD_MEDIA_MAX_PIXELS = 40_000_000;

/** Максимальный размер одного загружаемого изображения и лимит файлов на один документ из контракта. */
export const DASHBOARD_MEDIA_MAX_BYTES = REPORT_LIMITS.mediaMaxFileBytes;
export const DASHBOARD_MEDIA_MAX_FILES_PER_DOC = REPORT_LIMITS.maxMediaFilesPerDashboard;

/** Защитное окно (10 мин), чтобы параллельный `saveDocument` не удалил свежезагруженную картинку до сохранения. */
export const ORPHAN_MEDIA_GRACE_MS = 10 * 60_000;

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

/** Читает поток в буфер с жёстким потолком размера `maxBytes` (защита от подмены `Content-Length`). */
async function readStreamBounded(content: Readable, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of content) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      content.destroy();
      const maxMb = Math.round(maxBytes / (1024 * 1024));
      throw new DomainException(
        ErrorCode.REPORT_MEDIA_TOO_LARGE,
        `Размер изображения превышает ${maxMb} МБ`,
        { maxBytes },
        413,
      );
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total);
}

/**
 * Проверяет реальный формат изображения через `sharp` (по magic bytes, без доверия к клиентскому MIME)
 * и перекодирует файл со снятием EXIF/GPS/IPTC-метаданных (I8, защита от XSS/полиглотов).
 */
export async function sanitizeDashboardImage(
  content: Readable,
  input: { mime: string; size: number },
): Promise<{ stream: Readable; mime: string; size: number }> {
  assertDashboardMediaInput(input.mime, input.size);
  const raw = await readStreamBounded(content, DASHBOARD_MEDIA_MAX_BYTES);
  if (raw.length === 0) {
    throw new DomainException(
      ErrorCode.REPORT_MEDIA_INVALID_TYPE,
      'Загруженный файл изображения пуст',
    );
  }
  return runWithSharpSlot(async () => {
    try {
      const probe = sharp(raw, { limitInputPixels: DASHBOARD_MEDIA_MAX_PIXELS, animated: true });
      const meta = await probe.metadata();
      const canonicalMime = meta.format ? SHARP_FORMAT_TO_MIME[meta.format] : undefined;
      if (!canonicalMime) {
        throw new DomainException(
          ErrorCode.REPORT_MEDIA_INVALID_TYPE,
          'Допускаются только изображения PNG, JPEG, WebP или GIF',
        );
      }
      // Перекодируем без `.keepMetadata()`, чтобы удалить EXIF/GPS; `rotate()` применяет ориентацию до сброса EXIF.
      let sanitized: Buffer;
      if (meta.format === 'gif') {
        sanitized = await sharp(raw, {
          limitInputPixels: DASHBOARD_MEDIA_MAX_PIXELS,
          animated: true,
        })
          .gif()
          .toBuffer();
      } else if (meta.format === 'png') {
        sanitized = await sharp(raw, { limitInputPixels: DASHBOARD_MEDIA_MAX_PIXELS })
          .rotate()
          .png()
          .toBuffer();
      } else if (meta.format === 'webp') {
        sanitized = await sharp(raw, { limitInputPixels: DASHBOARD_MEDIA_MAX_PIXELS })
          .rotate()
          .webp({ quality: 90 })
          .toBuffer();
      } else {
        sanitized = await sharp(raw, { limitInputPixels: DASHBOARD_MEDIA_MAX_PIXELS })
          .rotate()
          .jpeg({ quality: 90 })
          .toBuffer();
      }
      if (sanitized.length > DASHBOARD_MEDIA_MAX_BYTES) {
        const maxMb = Math.round(DASHBOARD_MEDIA_MAX_BYTES / (1024 * 1024));
        throw new DomainException(
          ErrorCode.REPORT_MEDIA_TOO_LARGE,
          `Размер изображения превышает ${maxMb} МБ`,
          { maxBytes: DASHBOARD_MEDIA_MAX_BYTES },
          413,
        );
      }
      return {
        stream: Readable.from(sanitized),
        mime: canonicalMime,
        size: sanitized.length,
      };
    } catch (error) {
      if (error instanceof DomainException) throw error;
      throw new DomainException(
        ErrorCode.REPORT_MEDIA_INVALID_TYPE,
        'Файл не является корректным изображением PNG, JPEG, WebP или GIF',
      );
    }
  });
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
 * Формирует карту подписанных URL (`fileId → /api/v1/files/:id/content?exp=&sig=`)
 * ТОЛЬКО для тех `fileId`, которые реально привязаны к `(ownerScope, ownerId)` в `report_files` (защита от IDOR).
 */
export async function buildSignedDashboardMediaUrls(
  prisma: Pick<PrismaService, 'reportFile'>,
  signedUrls: SignedUrlService | undefined,
  ownerScope: 'home' | 'report',
  ownerId: string,
  document: DashboardDocument,
): Promise<Record<string, string> | undefined> {
  if (!signedUrls) return undefined;
  const ids = [...extractDashboardMediaFileIds(document)];
  if (ids.length === 0) return undefined;
  const bound = await prisma.reportFile.findMany({
    where: { ownerScope, ownerId, fileId: { in: ids } },
    select: { fileId: true },
  });
  if (bound.length === 0) return undefined;
  const map: Record<string, string> = {};
  for (const row of bound) {
    map[row.fileId] = signedUrls.fileContentUrl(row.fileId);
  }
  return map;
}

/**
 * Синхронно очищает отвязанные записи `report_files` для `(ownerScope, ownerId)`
 * после сохранения документа (C7) и возвращает `fileId`, у которых не осталось ни одной
 * ссылки в `report_files` (кандидаты на best-effort удаление из `FILE_STORAGE` после коммита).
 * `graceWindowMs` защищает свежезагруженные файлы от удаления параллельным `saveDocument`.
 */
export async function pruneOrphanedReportFiles(
  tx: TransactionClient,
  ownerScope: 'home' | 'report',
  ownerId: string,
  referencedFileIds: ReadonlySet<string>,
  graceWindowMs: number = ORPHAN_MEDIA_GRACE_MS,
): Promise<string[]> {
  const cutoff = graceWindowMs > 0 ? new Date(Date.now() - graceWindowMs) : null;
  const existing = await tx.reportFile.findMany({
    where: {
      ownerScope,
      ownerId,
      ...(cutoff ? { createdAt: { lt: cutoff } } : {}),
    },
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
 * Если передан `allowedFileIds`, копируются только файлы, реально присутствующие в документе.
 */
export async function cloneReportFileBindings(
  tx: TransactionClient,
  fromScope: 'home' | 'report',
  fromOwnerId: string,
  toOwnerId: string,
  actorId: string,
  allowedFileIds?: ReadonlySet<string>,
): Promise<void> {
  if (allowedFileIds && allowedFileIds.size === 0) return;
  const rows = await tx.reportFile.findMany({
    where: {
      ownerScope: fromScope,
      ownerId: fromOwnerId,
      ...(allowedFileIds ? { fileId: { in: [...allowedFileIds] } } : {}),
    },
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
