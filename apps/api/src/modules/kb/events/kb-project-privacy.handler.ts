import { Inject, Injectable, Optional } from '@nestjs/common';
import { PROJECT_EVENTS, type DomainEvent } from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import {
  FILE_TEXT_PURGER,
  type FileTextPurger,
} from '../../../core/ports/file-text-purger.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { KbAccessRepository } from '../kb-access.repository.js';

/**
 * Обработчик смены видимости проекта для очистки текстового кэша вложений БЗ (ADR-0050, #1709).
 * При переводе проекта `open → secret` (или при недоступном состоянии проекта — fail-closed)
 * немедленно удаляет извлечённый текст всех файлов проектных баз знаний этого проекта.
 */
@Injectable()
export class KbProjectPrivacyHandler {
  /** Маркер для `EventDispatcher` (`collectDispatcherHandlers` читает строго `static readonly eventTypes`). */
  static readonly eventTypes = [PROJECT_EVENTS.UPDATED] as const;

  constructor(
    private readonly repository: KbAccessRepository,
    private readonly logger: PinoLogger,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
    @Optional() @Inject(FILE_TEXT_PURGER) private readonly textPurger?: FileTextPurger,
  ) {
    this.logger.setContext(KbProjectPrivacyHandler.name);
  }

  /** Проверяет смену `visibility` проекта и очищает кэш текста вложений его проектных БЗ. */
  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!this.textPurger) return;
    const projectId =
      typeof event.payload['projectId'] === 'string' && event.payload['projectId'] !== ''
        ? event.payload['projectId']
        : null;
    if (!projectId) return;

    const rawFields = event.payload['fields'];
    const fields = Array.isArray(rawFields)
      ? rawFields.filter((f): f is string => typeof f === 'string')
      : [];
    // Реагируем только на изменение `visibility` (или на событие без списка `fields` — fail-closed).
    if (
      fields.length > 0 &&
      !fields.includes('visibility') &&
      typeof event.payload['visibility'] !== 'string'
    ) {
      return;
    }

    const visibility = this.projects ? await this.projects.visibilityOf(projectId) : null;
    // Fail-closed: чистим кэш текста при `visibility === 'secret'` или при недоступном статусе проекта.
    if (visibility === 'open') return;

    const fileIds = await this.repository.findFileIdsByProjectId(projectId);
    if (fileIds.length === 0) return;

    const purged = await this.textPurger.purgeByFileIds(fileIds);
    this.logger.info(
      { projectId, files: fileIds.length, purged },
      'Очищен текстовый кэш вложений проектной БЗ после смены видимости проекта',
    );
  }
}
