import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { CORRESPONDENCE_EVENTS, type DomainEvent, type DomainEventHandler } from '@nodus/contracts';

import { OCR_PROVIDER, type OcrProvider } from '../../../core/ports/ocr-provider.port.js';
import { FilesRepository } from '../files.repository.js';
import { FileOcrQueue } from '../ocr/file-ocr.queue.js';
import { FileTextPurgerProvider } from '../ports/file-text-purger.provider.js';
import { detectOcrFileKind } from '../text/file-text.triage.js';

/**
 * Приватность и восстановление кэша текста вложений (#922, #1275, ADR-0050):
 * - при включении конфиденциальности текст вложений удаляется at rest (`dropTextCache`);
 * - при явном снятии грифа (`confidential: true → false`) поддерживаемые вложения
 *   автоматически возвращаются в очередь `file-ocr`, чтобы текст и векторы восстановились
 *   без ручного бэкфилла (приватность перепроверяется fail-closed внутри `FileOcrService`).
 * Связь модулей событием (I3): files читает из payload только `fileIds` и факт смены флага.
 */
@Injectable()
export class LetterConfidentialTextHandler implements DomainEventHandler<Record<string, unknown>> {
  static readonly eventType = CORRESPONDENCE_EVENTS.LETTER_UPDATED;

  constructor(
    private readonly files: FilesRepository,
    private readonly logger: PinoLogger,
    @Optional() private readonly purger?: FileTextPurgerProvider,
    @Optional() @Inject(OCR_PROVIDER) private readonly ocr?: OcrProvider,
    @Optional() private readonly ocrQueue?: FileOcrQueue,
  ) {
    this.logger.setContext(LetterConfidentialTextHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (isLetterMarkedConfidential(event.payload)) {
      await dropTextCache(
        this.files,
        this.purger,
        this.logger,
        event.payload?.fileIds,
        'letter_confidential',
      );
      return;
    }
    if (isLetterDeclassified(event.payload)) {
      await restoreTextCache(
        this.files,
        this.ocr,
        this.ocrQueue,
        this.logger,
        event.payload?.fileIds,
      );
    }
  }
}

/** Удаление письма: вложений больше нет — кэш текста тоже не нужен. */
@Injectable()
export class LetterDeletedTextHandler implements DomainEventHandler<Record<string, unknown>> {
  static readonly eventType = CORRESPONDENCE_EVENTS.LETTER_DELETED;

  constructor(
    private readonly files: FilesRepository,
    private readonly logger: PinoLogger,
    @Optional() private readonly purger?: FileTextPurgerProvider,
  ) {
    this.logger.setContext(LetterDeletedTextHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    await dropTextCache(
      this.files,
      this.purger,
      this.logger,
      event.payload?.fileIds,
      'letter_deleted',
    );
  }
}

/** Проверяет явный переход письма в конфиденциальный режим (исключает спам `file.text_purged` на обычных PATCH, #1709). */
function isLetterMarkedConfidential(payload: Record<string, unknown> | undefined): boolean {
  if (!payload) return false;
  if (Array.isArray(payload.changes)) {
    return payload.changes.some((entry) => {
      if (!entry || typeof entry !== 'object') return false;
      const change = entry as { field?: unknown; to?: unknown };
      return change.field === 'confidential' && (change.to === true || change.to === 'true');
    });
  }
  return payload.confidential === true;
}

/** Проверяет, что событие фиксирует явное снятие грифа `confidential: true → false` (#1275). */
function isLetterDeclassified(payload: Record<string, unknown> | undefined): boolean {
  if (payload?.confidential !== false) return false;
  const changes = payload.changes;
  if (!Array.isArray(changes)) return false;
  return changes.some((item) => {
    if (!item || typeof item !== 'object') return false;
    const entry = item as Record<string, unknown>;
    if (entry.field !== 'confidential') return false;
    const wasTrue = entry.from === true || entry.from === 'true';
    const isFalse = entry.to === false || entry.to === 'false';
    return wasTrue && isFalse;
  });
}

/** Удаляет кэш извлечённого текста и страниц по списку идентификаторов файлов. */
async function dropTextCache(
  files: FilesRepository,
  purger: FileTextPurgerProvider | undefined,
  logger: PinoLogger,
  rawFileIds: unknown,
  reason: 'letter_confidential' | 'letter_deleted',
): Promise<void> {
  if (!Array.isArray(rawFileIds)) return;
  const fileIds = rawFileIds.filter((id): id is string => typeof id === 'string');
  const removed = purger
    ? await purger.purgeByFileIds(fileIds)
    : await files.deleteTextExtracts(fileIds);
  if (removed > 0) {
    logger.info({ reason, removed, files: fileIds.length }, 'Text cache dropped');
  }
}

/** Перепоставляет поддерживаемые вложения рассекреченного письма в очередь фонового OCR (#1275). */
async function restoreTextCache(
  files: FilesRepository,
  ocr: OcrProvider | undefined,
  ocrQueue: FileOcrQueue | undefined,
  logger: PinoLogger,
  rawFileIds: unknown,
): Promise<void> {
  if (!ocr?.isAvailable() || !ocrQueue) return;
  if (!Array.isArray(rawFileIds)) return;
  const fileIds = [...new Set(rawFileIds.filter((id): id is string => typeof id === 'string'))];
  if (fileIds.length === 0) return;

  const found = await files.findByIds(fileIds);
  let queued = 0;
  for (const file of found) {
    if (file.scanStatus === 'infected' || file.derivedFrom != null) continue;
    if (!detectOcrFileKind(file.name, file.mime)) continue;
    await ocrQueue.enqueueTriage(file.id, 'letter', file.version);
    queued += 1;
  }
  if (queued > 0) {
    logger.info(
      { reason: 'letter_declassified', queued, files: fileIds.length },
      'OCR re-enqueued after letter declassification',
    );
  }
}
