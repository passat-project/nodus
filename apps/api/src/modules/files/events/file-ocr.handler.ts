import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CORRESPONDENCE_EVENTS,
  FILE_EVENTS,
  ocrSourceKindSchema,
  type DomainEvent,
  type DomainEventHandler,
} from '@nodus/contracts';

import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { OCR_PROVIDER, type OcrProvider } from '../../../core/ports/ocr-provider.port.js';
import { FilesRepository } from '../files.repository.js';
import { FILE_OCR_CONFIG, getFileOcrConfig, type FileOcrConfig } from '../ocr/file-ocr.config.js';
import { FileOcrQueue } from '../ocr/file-ocr.queue.js';
import { detectOcrFileKind } from '../text/file-text.triage.js';

/**
 * Подписка на `correspondence.letter_received` и `correspondence.letter_attachment_uploaded` (#1246, #464):
 * вложения входящих и исходящих писем (PDF, DOCX, растровые сканы/фото) уходят в очередь `file-ocr`
 * с высшим приоритетом (`OCR_PRIORITY_LETTER`, по умолчанию 1).
 * Учитывает фичефлаг `correspondence` (I10), `scanStatus`, `derivedFrom` и `confidential` (#1709).
 */
@Injectable()
export class FileOcrLetterHandler implements DomainEventHandler<Record<string, unknown>> {
  static readonly eventTypes = [
    CORRESPONDENCE_EVENTS.LETTER_RECEIVED,
    CORRESPONDENCE_EVENTS.LETTER_ATTACHMENT_UPLOADED,
  ] as const;

  constructor(
    @Inject(OCR_PROVIDER) private readonly ocr: OcrProvider,
    private readonly files: FilesRepository,
    private readonly queue: FileOcrQueue,
    @Optional() private readonly flags?: FeatureFlagService,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!this.ocr.isAvailable()) return;
    if (this.flags && !(await this.flags.isEnabled('correspondence'))) return;
    if (event.payload?.confidential === true) return;
    const rawIds = event.payload?.fileIds;
    if (!Array.isArray(rawIds) || rawIds.length === 0) return;
    for (const raw of rawIds) {
      if (typeof raw !== 'string') continue;
      const file = await this.files.findById(raw);
      if (!file || file.scanStatus === 'infected' || file.derivedFrom != null) continue;
      if (!detectOcrFileKind(file.name, file.mime)) continue;
      await this.queue.enqueueTriage(file.id, 'letter', file.version);
    }
  }
}

/**
 * Подписка на `file.version_created` (#1246):
 * при сохранении новой версии документа (например из ONLYOFFICE) пересчитываем
 * текстовый индекс со средним приоритетом (`OCR_PRIORITY_DOCUMENT`, по умолчанию 5).
 * Картинки в чатах намеренно не подписываются (решение владельца 05.12.2026).
 */
@Injectable()
export class FileOcrVersionHandler implements DomainEventHandler<Record<string, unknown>> {
  static readonly eventType = FILE_EVENTS.VERSION_CREATED;

  constructor(
    @Inject(OCR_PROVIDER) private readonly ocr: OcrProvider,
    private readonly files: FilesRepository,
    private readonly queue: FileOcrQueue,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!this.ocr.isAvailable()) return;
    const fileId = event.payload?.fileId;
    if (typeof fileId !== 'string') return;
    const file = await this.files.findById(fileId);
    if (!file || file.scanStatus === 'infected' || file.derivedFrom != null) return;
    if (!detectOcrFileKind(file.name, file.mime)) return;
    await this.queue.enqueueTriage(file.id, 'document', file.version);
  }
}

/**
 * Подписка на `file.ocr_requested` (#1246, #1250):
 * универсальная точка входа фонового OCR для вложений, создаваемых после
 * основного события сущности (`letter_body_pdf` писем, PDF/сканы базы знаний,
 * PDF/DOCX и скриншоты чатов). Вложения чатов отключаются флагом `OCR_CHAT_ENABLED`.
 */
@Injectable()
export class FileOcrRequestedHandler implements DomainEventHandler<Record<string, unknown>> {
  static readonly eventType = FILE_EVENTS.OCR_REQUESTED;

  constructor(
    @Inject(OCR_PROVIDER) private readonly ocr: OcrProvider,
    private readonly files: FilesRepository,
    private readonly queue: FileOcrQueue,
    @Optional() @Inject(FILE_OCR_CONFIG) private readonly config?: FileOcrConfig,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!this.ocr.isAvailable()) return;
    const fileId = event.payload?.fileId;
    if (typeof fileId !== 'string') return;
    const parsedSource = ocrSourceKindSchema.safeParse(event.payload?.sourceKind);
    const sourceKind = parsedSource.success ? parsedSource.data : 'document';
    const effectiveConfig = this.config ?? getFileOcrConfig();
    if (
      (sourceKind === 'chat_doc' || sourceKind === 'chat_image') &&
      !effectiveConfig.chatEnabled
    ) {
      return;
    }
    const file = await this.files.findById(fileId);
    if (!file || file.scanStatus === 'infected' || file.derivedFrom != null) return;
    if (!detectOcrFileKind(file.name, file.mime)) return;
    await this.queue.enqueueTriage(file.id, sourceKind, file.version);
  }
}
