import { Injectable, Optional } from '@nestjs/common';
import type { SearchSourceType } from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import { SearchSourceRegistry } from '../../core/ports/search-source.registry.js';
import {
  SEARCH_SOURCE_LIMITS,
  type SearchSourceDocument,
} from '../../core/ports/search-source.port.js';
import { SearchChunksRepository } from './chunks/search-chunks.repository.js';
import { SEARCH_EMBED_PRIORITY, SearchEmbedQueue } from './chunks/search-embed.queue.js';
import { SearchIndexRepository } from './search-index.repository.js';
import { clampSearchText } from './search-text.js';

/**
 * Индексатор проекции (#952, Р6/Р16): точечная переиндексация по id из
 * outbox-событий и полный скан для бэкфилла. Провайдеры источников —
 * единственный путь чтения чужих данных (ADR-0012); запись — только в
 * `search_documents` (SearchIndexRepository).
 *
 * Текст чистится и обрезается здесь, а не в провайдерах: C0-символы (кроме
 * `\n`/`\t`) вырезаются до записи — маркеры сниппета `\u0001`/`\u0002` не
 * могут прийти из данных (Р8); title ≤ 500, body ≤ 4000 (Р15).
 */
@Injectable()
export class SearchIndexService {
  constructor(
    private readonly repository: SearchIndexRepository,
    private readonly registry: SearchSourceRegistry,
    private readonly logger: PinoLogger,
    @Optional() private readonly chunksRepo?: SearchChunksRepository,
    @Optional() private readonly embedQueue?: SearchEmbedQueue,
  ) {
    this.logger.setContext(SearchIndexService.name);
  }

  /** Точечно переиндексировать источники (события, ручные пересчёты). */
  async indexIds(type: SearchSourceType, ids: readonly string[]): Promise<void> {
    const provider = this.registry.get(type);
    const unique = [...new Set(ids)];
    if (!provider || unique.length === 0) return;
    await this.apply(await provider.load(unique));
  }

  /** Переименование/архивация подразделения: переиндексировать его сотрудников. */
  async indexByDepartment(departmentId: string): Promise<void> {
    const provider = this.registry.get('employee');
    if (!provider?.loadByDepartment) return;
    await this.apply(await provider.loadByDepartment(departmentId));
  }

  /** Переименование/назначение должности: держатели меняют текст. */
  async indexByPosition(positionId: string): Promise<void> {
    const provider = this.registry.get('employee');
    if (!provider?.loadByPosition) return;
    await this.apply(await provider.loadByPosition(positionId));
  }

  /** Обновление/восстановление базы знаний: переиндексировать все статьи этой базы (#1208). */
  async indexBySpace(spaceId: string): Promise<void> {
    const provider = this.registry.get('kb_page');
    if (!provider?.loadBySpace) return;
    await this.apply(await provider.loadBySpace(spaceId));
  }

  /** Завершение OCR вложения: переиндексировать все связанные источники (письма, чаты, БЗ — #1246, #1250). */
  async indexByFile(fileId: string): Promise<void> {
    for (const provider of this.registry.all()) {
      if (!provider.loadByFile) continue;
      await this.apply(await provider.loadByFile(fileId));
    }
  }

  /** Смена конфиденциальности/удаление письма: переиндексировать сообщения его беседы (ADR-0050, #1250). */
  async indexMessagesByLetter(letterId: string): Promise<void> {
    const provider = this.registry.get('message');
    if (!provider?.loadByLetter) return;
    await this.apply(await provider.loadByLetter(letterId));
  }

  /** Смена конфиденциальности/удаление задачи: переиндексировать сообщения её беседы (ADR-0050, #1251). */
  async indexMessagesByTask(taskId: string): Promise<void> {
    const provider = this.registry.get('message');
    if (!provider?.loadByTask) return;
    await this.apply(await provider.loadByTask(taskId));
  }

  /** Немедленно удаляет чанки `search_chunks` для указанных файлов (удаление/конфиденциальность, ADR-0050). */
  async removeByFileIds(fileIds: readonly string[]): Promise<void> {
    await this.chunksRepo?.deleteByFileIds(fileIds);
  }

  /** Архивация базы знаний: синхронно убрать все её статьи из выдачи и `search_chunks` (#1208, #1251). */
  async removeBySpace(spaceId: string): Promise<void> {
    // Сначала удаляем чанки (JOIN по search_documents.space_id), затем саму проекцию.
    await this.chunksRepo?.deleteBySpace(spaceId);
    await this.repository.removeBySpace(spaceId);
  }

  /** Жёсткое удаление источника (#101): строку проекции надо убрать, а не
   *  переиндексировать — `indexIds` для удалённой строки вернёт пусто и
   *  оставит tombstone-документ. */
  async removeIds(type: SearchSourceType, ids: readonly string[]): Promise<void> {
    const unique = [...new Set(ids)];
    for (const id of unique) {
      await this.chunksRepo?.deleteBySource(type, id);
      await this.repository.remove(type, id, new Date());
    }
  }

  /** Полный скан источника для бэкфилла; возвращает число обработанных строк
   *  (включая tombstones — скан снимает устаревшие строки). */
  async scan(type: SearchSourceType): Promise<number> {
    const provider = this.registry.get(type);
    if (!provider) return 0;
    let cursor = null as Awaited<ReturnType<typeof provider.scan>>['next'];
    let processed = 0;
    do {
      const page = await provider.scan(cursor, 500);
      await this.apply(page.rows, SEARCH_EMBED_PRIORITY.backfill);
      processed += page.rows.length;
      cursor = page.next;
      // Пустая страница с непустым курсором — защита от вечного цикла
      // провайдера, который не двигает курсор.
      if (page.rows.length === 0) break;
    } while (cursor !== null);
    this.logger.info({ type, processed }, 'Search source scan finished');
    return processed;
  }

  /** Tombstone удаляет строку; остальные — upsert в одной транзакции пачки + синк `search_chunks`. */
  private async apply(
    documents: readonly SearchSourceDocument[],
    embedPriority: number = SEARCH_EMBED_PRIORITY.fresh,
  ): Promise<void> {
    const rows = documents.flatMap((document) =>
      'deleted' in document
        ? []
        : [
            {
              ...document,
              title: clampSearchText(document.title, SEARCH_SOURCE_LIMITS.title),
              body: clampSearchText(document.body, SEARCH_SOURCE_LIMITS.body),
              keywords: clampSearchText(document.keywords, SEARCH_SOURCE_LIMITS.title),
            },
          ],
    );
    await this.repository.apply(rows);
    for (const document of documents) {
      if ('deleted' in document) {
        await this.chunksRepo?.deleteBySource(document.type, document.id);
        await this.repository.remove(document.type, document.id, document.sourceUpdatedAt);
      } else if (document.confidential) {
        // ADR-0050 (#1251): конфиденциальные сущности немедленно сносятся из `search_chunks`.
        await this.chunksRepo?.deleteBySource(document.type, document.id);
      } else {
        // Синхронно удаляем чанки отвязанных вложений до асинхронного пересчёта.
        await this.chunksRepo?.deleteStaleAttachmentChunks(
          document.type,
          document.id,
          document.attachmentFileIds ?? [],
        );
        await this.embedQueue?.enqueueSource(document.type, document.id, embedPriority);
      }
    }
  }
}
