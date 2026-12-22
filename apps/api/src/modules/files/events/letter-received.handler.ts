import { Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { CORRESPONDENCE_EVENTS, type DomainEvent, type DomainEventHandler } from '@nodus/contracts';

import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { DerivativesQueue } from '../derivatives/derivatives.queue.js';
import { DerivativesService } from '../derivatives/derivatives.service.js';
import { FilesRepository } from '../files.repository.js';

/**
 * Подписка files на `correspondence.letter_received` и
 * `correspondence.letter_attachment_uploaded` (#55, B5; #464): письмо поступило
 * или в черновик исходящего загружен документ — офисным вложениям нужна
 * PDF-копия (просмотр, миниатюра и отправка по почте, конвейер #139).
 * Тяжёлая работа — очередь, не HTTP-запрос. Идемпотентность — jobId
 * `deriv-<fileId>-v<n>`. Связь модулей событием (I3): files читает только id
 * файлов из payload, таблиц писем не знает.
 */
@Injectable()
export class LetterReceivedHandler implements DomainEventHandler<Record<string, unknown>> {
  static readonly eventTypes = [
    CORRESPONDENCE_EVENTS.LETTER_RECEIVED,
    CORRESPONDENCE_EVENTS.LETTER_ATTACHMENT_UPLOADED,
  ] as const;

  constructor(
    private readonly files: FilesRepository,
    private readonly derivatives: DerivativesService,
    private readonly queue: DerivativesQueue,
    private readonly logger: PinoLogger,
    @Optional() private readonly flags?: FeatureFlagService,
  ) {
    this.logger.setContext(LetterReceivedHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (this.flags && !(await this.flags.isEnabled('correspondence'))) return;
    const rawList = Array.isArray(event.payload?.fileIds)
      ? event.payload.fileIds
      : typeof event.payload?.fileId === 'string'
        ? [event.payload.fileId]
        : [];
    if (rawList.length === 0) return;
    for (const raw of rawList) {
      if (typeof raw !== 'string') continue;
      const file = await this.files.findById(raw);
      if (!file || file.scanStatus === 'infected' || !this.derivatives.shouldGeneratePdf(file.name))
        continue;
      await this.queue.enqueuePdf(raw, file.version);
    }
  }
}
