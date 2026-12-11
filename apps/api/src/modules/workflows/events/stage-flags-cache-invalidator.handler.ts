import { Injectable } from '@nestjs/common';
import { WORKFLOW_EVENTS, type DomainEventHandler } from '@nodus/contracts';

import { ProcessCatalogReaderProvider } from '../ports/process-catalog-reader.provider.js';

/**
 * Подписчик событий каталога процессов (#1431): сбрасывает 30-секундный кэш
 * `liveStageFlags` в `ProcessCatalogReaderProvider` сразу при публикации
 * маршрута или изменении/архивации типа процесса.
 */
@Injectable()
export class StageFlagsCacheInvalidatorHandler implements DomainEventHandler {
  static readonly eventTypes = [
    WORKFLOW_EVENTS.PUBLISHED,
    WORKFLOW_EVENTS.TYPE_CREATED,
    WORKFLOW_EVENTS.TYPE_UPDATED,
    WORKFLOW_EVENTS.TYPE_ARCHIVED,
  ] as const;

  constructor(private readonly catalog: ProcessCatalogReaderProvider) {}

  async handle(): Promise<void> {
    this.catalog.invalidateStageFlagsCache();
  }
}
