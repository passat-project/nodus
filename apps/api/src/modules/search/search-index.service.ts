import { Inject, Injectable, Optional } from '@nestjs/common';
import type { SearchSourceType } from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import { SearchSourceRegistry } from '../../core/ports/search-source.registry.js';
import type { SearchSourceDocument } from '../../core/ports/search-source.port.js';
import { CHAT_EPISODE_READER, type ChatEpisodeReader } from '../chat/chat-episode-reader.port.js';
import { SearchChunksRepository } from './chunks/search-chunks.repository.js';
import { SEARCH_EMBED_PRIORITY, SearchEmbedQueue } from './chunks/search-embed.queue.js';
import {
  applySearchChunkSideEffects,
  flushDeferredConversations,
  partitionSearchDocumentsForApply,
} from './search-index-apply.helper.js';
import {
  indexSearchMessageEvent,
  type ChatMessageEventKind,
} from './search-index-message.helper.js';
import { SearchIndexRepository } from './search-index.repository.js';

export type { ChatMessageEventKind };

/** Размер пачки upsert в `search_documents` (30-с транзакция, согласовано с `SYNC_TX_TIMEOUT_MS`). */
const APPLY_DOCS_BATCH_SIZE = 100;
/** Размер чанка загрузки ID провайдером (защита от OOM и лимита bind-параметров PG, #1833). */
const LOAD_IDS_BATCH_SIZE = 200;
/** Максимум параллельных `repository.remove` при массовых tombstones в `apply()` (не исчерпывает пул PG, #1269). */
const TOMBSTONE_REMOVE_CONCURRENCY = 4;

/**
 * Индексатор проекции (#952, Р6/Р16, #1269): точечная переиндексация по id из
 * outbox-событий и полный скан для бэкфилла. Провайдеры источников —
 * единственный путь чтения чужих данных (ADR-0012); запись — только в
 * `search_documents` (`SearchIndexRepository`) и `search_chunks` (`SearchChunksRepository`).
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
    @Optional() @Inject(CHAT_EPISODE_READER) private readonly chatReader?: ChatEpisodeReader,
  ) {
    this.logger.setContext(SearchIndexService.name);
  }

  /** Точечная индексация по ID чанками по 200; `clearTombstones` снимает надгробия при восстановлении (#1709, #1833). */
  async indexIds(
    type: SearchSourceType,
    ids: readonly string[],
    opts?: { clearTombstones?: boolean; syncLinkedFiles?: boolean },
  ): Promise<void> {
    const provider = this.registry.get(type);
    const unique = [...new Set(ids)];
    if (!provider || unique.length === 0) return;
    for (let offset = 0; offset < unique.length; offset += LOAD_IDS_BATCH_SIZE) {
      const chunk = unique.slice(offset, offset + LOAD_IDS_BATCH_SIZE);
      await this.apply(await provider.load(chunk), SEARCH_EMBED_PRIORITY.fresh, opts);
    }
  }

  /** Обрабатывает событие сообщения чата с раздельной стратегией FTS, вложений и эпизодов (#1269). */
  async indexMessageEvent(
    messageId: string,
    kind: ChatMessageEventKind,
    hint?: { conversationId?: string | null; threadRootId?: string | null },
  ): Promise<void> {
    await indexSearchMessageEvent(
      {
        registry: this.registry,
        chunksRepo: this.chunksRepo,
        embedQueue: this.embedQueue,
        chatReader: this.chatReader,
        applyDocs: (docs, priority, opts) => this.apply(docs, priority, opts),
      },
      messageId,
      kind,
      hint,
    );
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

  /** Обновление/восстановление базы знаний: потоково переиндексирует статьи этой базы (#1208, #1709). */
  async indexBySpace(spaceId: string, opts?: { clearTombstones?: boolean }): Promise<void> {
    const provider = this.registry.get('kb_page');
    if (!provider) return;
    if (provider.forEachBySpace) {
      await provider.forEachBySpace(spaceId, (batch) =>
        this.apply(batch, SEARCH_EMBED_PRIORITY.fresh, opts),
      );
      return;
    }
    if (provider.loadBySpace) {
      await this.apply(await provider.loadBySpace(spaceId), SEARCH_EMBED_PRIORITY.fresh, opts);
    }
  }

  /** Завершение OCR вложения: переиндексировать все связанные источники (письма, чаты, БЗ — #1246, #1250). */
  async indexByFile(fileId: string): Promise<void> {
    for (const provider of this.registry.all()) {
      if (!provider.loadByFile) continue;
      // `syncLinkedFiles: false` исключает O(N²) переиндексацию соседних вложений (#1833).
      await this.apply(await provider.loadByFile(fileId), SEARCH_EMBED_PRIORITY.fresh, {
        scheduleChatBackfill: false,
        syncLinkedFiles: false,
      });
    }
  }

  /** Смена конфиденциальности/проекта или удаление письма: потоково переиндексирует сообщения беседы (ADR-0050, #1250, #1709). */
  async indexMessagesByLetter(letterId: string): Promise<void> {
    const provider = this.registry.get('message');
    if (!provider) return;
    if (provider.forEachByLetter) {
      await this.runStreamWithDedupedConversations((onBatch) =>
        provider.forEachByLetter!(letterId, onBatch),
      );
      return;
    }
    if (provider.loadByLetter) {
      await this.apply(await provider.loadByLetter(letterId));
    }
  }

  /** Смена конфиденциальности/проекта или удаление задачи: потоково переиндексирует сообщения беседы (ADR-0050, #1251, #1709). */
  async indexMessagesByTask(taskId: string): Promise<void> {
    const provider = this.registry.get('message');
    if (!provider) return;
    if (provider.forEachByTask) {
      await this.runStreamWithDedupedConversations((onBatch) =>
        provider.forEachByTask!(taskId, onBatch),
      );
      return;
    }
    if (provider.loadByTask) {
      await this.apply(await provider.loadByTask(taskId));
    }
  }

  /** Архивация/разархивация проекта: переиндексировать все его папки (`project_node`, #1395). */
  async indexNodesByProject(
    projectId: string,
    opts?: { clearTombstones?: boolean },
  ): Promise<void> {
    await this.indexByProject('project_node', projectId, opts);
  }

  /** Потоково переиндексирует сущности указанного типа, привязанные к проекту `projectId` (#1709). */
  async indexByProject(
    type: SearchSourceType,
    projectId: string,
    opts?: { clearTombstones?: boolean; syncLinkedFiles?: boolean },
  ): Promise<void> {
    const provider = this.registry.get(type);
    if (!provider) return;
    if (provider.forEachByProject) {
      await this.runStreamWithDedupedConversations(
        (onBatch) => provider.forEachByProject!(projectId, onBatch),
        opts,
      );
      return;
    }
    if (provider.loadByProject) {
      await this.apply(await provider.loadByProject(projectId), SEARCH_EMBED_PRIORITY.fresh, opts);
    }
  }

  /** Каскад переиндексации дочерних сущностей проекта при смене `visibility` (`open` ↔ `secret`, W11-01, #1709, #1833). */
  async reindexProjectVisibilityCascade(projectId: string): Promise<void> {
    const linkedBefore =
      typeof this.repository.findLinkedFileIdsByProject === 'function'
        ? await this.repository.findLinkedFileIdsByProject(projectId)
        : [];
    const cascadeTypes: readonly SearchSourceType[] = [
      'project_node',
      'task',
      'letter',
      'kb_page',
      'message',
    ];
    // Отключаем попутную синхронизацию `file` внутри батчей, чтобы каждый затронутый файл
    // переиндексировался ровно один раз чанками по `LOAD_IDS_BATCH_SIZE` после обновления всех родителей.
    for (const type of cascadeTypes) {
      await this.indexByProject(type, projectId, { syncLinkedFiles: false });
    }
    const linkedAfter =
      typeof this.repository.findLinkedFileIdsByProject === 'function'
        ? await this.repository.findLinkedFileIdsByProject(projectId)
        : [];
    const affectedFiles = [...new Set([...linkedBefore, ...linkedAfter])];
    if (affectedFiles.length > 0) {
      await this.indexIds('file', affectedFiles, { syncLinkedFiles: false });
    }
  }

  /** Переиндексирует `file`-документы, привязанные к сущности (смена конфиденциальности/проекта, #1833). */
  async indexLinkedFilesForSource(
    sourceType: SearchSourceType,
    sourceId: string,
    extraFileIds: readonly string[] = [],
  ): Promise<void> {
    const linked =
      typeof this.repository.findLinkedFileIdsBySource === 'function'
        ? await this.repository.findLinkedFileIdsBySource(sourceType, sourceId)
        : [];
    const allIds = [...new Set([...linked, ...extraFileIds])];
    if (allIds.length > 0) {
      await this.indexIds('file', allIds);
    }
  }

  /** Немедленно удаляет чанки `search_chunks` для указанных файлов (удаление/конфиденциальность, ADR-0050). */
  async removeByFileIds(fileIds: readonly string[]): Promise<void> {
    await this.chunksRepo?.deleteByFileIds(fileIds);
  }

  /** Архивация базы знаний: сначала убираем строки `search_documents`, затем их `search_chunks` (закрывает гонку `FOR SHARE`, #1269). */
  async removeBySpace(spaceId: string): Promise<void> {
    const removedIds = (await this.repository.removeBySpace(spaceId)) ?? [];
    if (removedIds.length > 0 && this.chunksRepo?.deleteBySources) {
      await this.chunksRepo.deleteBySources('kb_page', removedIds);
      return;
    }
    await this.chunksRepo?.deleteBySpace(spaceId);
  }

  /** Жёсткое удаление источника (#101): сначала убираем строку `search_documents`, затем `search_chunks`. */
  async removeIds(type: SearchSourceType, ids: readonly string[]): Promise<void> {
    const unique = [...new Set(ids)];
    for (const id of unique) {
      await this.repository.remove(type, id, new Date());
      await this.chunksRepo?.deleteBySource(type, id);
      if (type === 'message') {
        await this.chunksRepo?.deleteMessageTextByMessageIds([id]);
      }
    }
  }

  /** Полный скан источника для бэкфилла; возвращает число обработанных строк. */
  async scan(type: SearchSourceType): Promise<number> {
    const provider = this.registry.get(type);
    if (!provider) return 0;
    let cursor = null as Awaited<ReturnType<typeof provider.scan>>['next'];
    let processed = 0;
    const chatConversations = new Set<string>();
    do {
      const page = await provider.scan(cursor, 500);
      if (type === 'message') {
        for (const doc of page.rows) {
          if (!('deleted' in doc) && !doc.confidential && doc.conversationId) {
            chatConversations.add(doc.conversationId);
          }
        }
      }
      await this.apply(page.rows, SEARCH_EMBED_PRIORITY.backfill, {
        scheduleChatBackfill: false,
        syncLinkedFiles: false,
      });
      processed += page.rows.length;
      cursor = page.next;
      if (page.rows.length === 0) break;
    } while (cursor !== null);

    for (const conversationId of chatConversations) {
      await this.embedQueue?.enqueueChatConversationBackfill(
        conversationId,
        SEARCH_EMBED_PRIORITY.backfill,
      );
    }
    await this.repository.pruneExpiredTombstones?.();
    this.logger.info({ type, processed }, 'Search source scan finished');
    return processed;
  }

  /** Выполняет потоковую переиндексацию с дедупликацией побочных эффектов по беседам (1 операция на беседу, #1709). */
  private async runStreamWithDedupedConversations(
    run: (onBatch: (batch: SearchSourceDocument[]) => Promise<void>) => Promise<void>,
    opts?: { clearTombstones?: boolean; syncLinkedFiles?: boolean },
  ): Promise<void> {
    const deferredConversations = { confidential: new Set<string>(), active: new Set<string>() };
    await run((batch) =>
      this.apply(batch, SEARCH_EMBED_PRIORITY.fresh, { ...opts, deferredConversations }),
    );
    await flushDeferredConversations(
      deferredConversations,
      { chunksRepo: this.chunksRepo, embedQueue: this.embedQueue },
      SEARCH_EMBED_PRIORITY.fresh,
    );
  }

  /** Tombstone удаляет строку; остальные — upsert в одной транзакции пачки + синк `search_chunks`. */
  private async apply(
    documents: readonly SearchSourceDocument[],
    embedPriority: number = SEARCH_EMBED_PRIORITY.fresh,
    opts?: {
      scheduleChatBackfill?: boolean;
      clearTombstones?: boolean;
      syncLinkedFiles?: boolean;
      deferredConversations?: { confidential: Set<string>; active: Set<string> };
    },
  ): Promise<void> {
    const batch = partitionSearchDocumentsForApply(
      documents,
      embedPriority,
      opts?.scheduleChatBackfill ?? true,
    );
    if (batch.rows.length === 0) {
      await this.repository.apply([]);
    } else {
      for (let offset = 0; offset < batch.rows.length; offset += APPLY_DOCS_BATCH_SIZE) {
        const slice = batch.rows.slice(offset, offset + APPLY_DOCS_BATCH_SIZE);
        if (opts?.clearTombstones) await this.repository.apply(slice, { clearTombstones: true });
        else await this.repository.apply(slice);
      }
    }

    await applySearchChunkSideEffects(
      batch,
      { repository: this.repository, chunksRepo: this.chunksRepo, embedQueue: this.embedQueue },
      embedPriority,
      TOMBSTONE_REMOVE_CONCURRENCY,
      opts?.deferredConversations,
    );

    // Автоматически доиндексируем прикреплённые файлы родителя в `source_type = 'file'` чанками (#1833),
    // чтобы новые вложения задач/писем/чатов/БЗ сразу появлялись во вкладке «Файлы».
    if (opts?.syncLinkedFiles !== false && batch.linkedFileIdsToSync.size > 0) {
      const fileProvider = this.registry.get('file');
      if (fileProvider) {
        const linkedIds = [...batch.linkedFileIdsToSync];
        for (let offset = 0; offset < linkedIds.length; offset += LOAD_IDS_BATCH_SIZE) {
          const chunk = linkedIds.slice(offset, offset + LOAD_IDS_BATCH_SIZE);
          const fileDocs = await fileProvider.load(chunk);
          await this.apply(fileDocs, embedPriority, {
            scheduleChatBackfill: false,
            syncLinkedFiles: false,
            clearTombstones: opts?.clearTombstones,
          });
        }
      }
    }
  }
}
