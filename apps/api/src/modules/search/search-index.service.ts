import { Inject, Injectable, Optional } from '@nestjs/common';
import type { SearchSourceType } from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import { SearchSourceRegistry } from '../../core/ports/search-source.registry.js';
import type { SearchSourceDocument } from '../../core/ports/search-source.port.js';
import { CHAT_EPISODE_READER, type ChatEpisodeReader } from '../chat/chat-episode-reader.port.js';
import { SearchChunksRepository } from './chunks/search-chunks.repository.js';
import {
  CHAT_EMBED_DEBOUNCE_MS,
  CHAT_EMBED_EDIT_DEBOUNCE_MS,
  SEARCH_EMBED_PRIORITY,
  SearchEmbedQueue,
} from './chunks/search-embed.queue.js';
import { partitionSearchDocumentsForApply } from './search-index-apply.helper.js';
import { SearchIndexRepository } from './search-index.repository.js';

/** Режим пересборки эпизода/треда чата для события сообщения (#1269). */
export type ChatMessageEventKind = 'created' | 'edited' | 'deleted';

/** Размер пачки upsert в `search_documents` (30-с транзакция, согласовано с `SYNC_TX_TIMEOUT_MS`). */
const APPLY_DOCS_BATCH_SIZE = 100;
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

  /** Точечно переиндексировать источники (события, ручные пересчёты). */
  async indexIds(type: SearchSourceType, ids: readonly string[]): Promise<void> {
    const provider = this.registry.get(type);
    const unique = [...new Set(ids)];
    if (!provider || unique.length === 0) return;
    await this.apply(await provider.load(unique));
  }

  /**
   * Обрабатывает событие сообщения чата (`MESSAGE_SENT`, `MESSAGE_EDITED`, `MESSAGE_DELETED`,
   * `POLL_EDITED`, `VOICE_TRANSCRIBED`) с раздельной стратегией для FTS, вложений и эпизодов (#1269):
   * - `search_documents` (FTS) обновляется немедленно;
   * - вложения (`attachmentFileIds`) ставятся в `search-embed` немедленно;
   * - текстовые чанки эпизодов/тредов: при `created` — debounce 2 мин на хвост/тред;
   *   при `edited`/`deleted` — синхронная очистка (для `deleted`) + debounce 5 с на локальное окно
   *   (и на тред, если это ответ или корень треда).
   */
  async indexMessageEvent(
    messageId: string,
    kind: ChatMessageEventKind,
    hint?: { conversationId?: string | null; threadRootId?: string | null },
  ): Promise<void> {
    const provider = this.registry.get('message');
    const docs = provider ? await provider.load([messageId]) : [];
    const doc = docs[0];
    // Применяем проекцию FTS и вложений без постановки conversation-backfill.
    await this.apply(docs, SEARCH_EMBED_PRIORITY.fresh, { scheduleChatBackfill: false });

    // Если `doc` — tombstone или `confidential`, его чанки уже синхронно удалены внутри `this.apply(docs)`.
    const alreadyPurgedInApply = Boolean(doc && ('deleted' in doc || doc.confidential));
    if (!alreadyPurgedInApply) {
      if (kind === 'deleted') {
        await this.chunksRepo?.deleteMessageTextByMessageIds([messageId]);
      } else if (kind === 'edited') {
        // При правке корня длинного треда сносим только основную ленту и 0-й чанк треда (не все 200 чанков).
        if (this.chunksRepo?.deleteEditedMessageTextById) {
          await this.chunksRepo.deleteEditedMessageTextById(messageId);
        } else {
          await this.chunksRepo?.deleteMessageTextByMessageIds([messageId]);
        }
      }
    }
    // Если сообщение принадлежит конфиденциальной беседе — эпизод не ставим (ADR-0050).
    if (doc && !('deleted' in doc) && doc.confidential) return;
    if (!this.embedQueue) return;

    const target = this.chatReader ? await this.chatReader.resolveMessageTargets(messageId) : null;
    if (target?.confidential) return;
    const conversationId =
      target?.conversationId ??
      (doc && !('deleted' in doc) ? doc.conversationId : null) ??
      hint?.conversationId ??
      null;
    if (!conversationId) return;

    const threadRootId =
      target !== null
        ? target.threadRootId
        : doc && !('deleted' in doc) && typeof doc.payload['threadRootId'] === 'string'
          ? doc.payload['threadRootId']
          : (hint?.threadRootId ?? null);

    const delayMs = kind === 'created' ? CHAT_EMBED_DEBOUNCE_MS : CHAT_EMBED_EDIT_DEBOUNCE_MS;

    if (threadRootId) {
      await this.embedQueue.enqueueChatEpisode({
        conversationId,
        threadRootId,
        ...(kind !== 'created' ? { pivotMessageId: messageId } : {}),
        delayMs,
      });
      return;
    }

    // Основная лента: для нового сообщения — хвост беседы (единый debounced-джоб),
    // для правки/удаления — точечное временное окно вокруг `pivotMessageId`.
    await this.embedQueue.enqueueChatEpisode({
      conversationId,
      threadRootId: null,
      ...(kind !== 'created' ? { pivotMessageId: messageId } : {}),
      delayMs,
    });
    // Правка или удаление корня треда обновляет также контекст самого треда (для длинных тредов > 400 — его 0-е окно).
    if (kind !== 'created' && target?.hasThreadReplies) {
      await this.embedQueue.enqueueChatEpisode({
        conversationId,
        threadRootId: messageId,
        pivotMessageId: messageId,
        delayMs,
      });
    }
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
  async indexBySpace(spaceId: string): Promise<void> {
    const provider = this.registry.get('kb_page');
    if (!provider) return;
    if (provider.forEachBySpace) {
      await provider.forEachBySpace(spaceId, (batch) => this.apply(batch));
      return;
    }
    if (provider.loadBySpace) {
      await this.apply(await provider.loadBySpace(spaceId));
    }
  }

  /** Завершение OCR вложения: переиндексировать все связанные источники (письма, чаты, БЗ — #1246, #1250). */
  async indexByFile(fileId: string): Promise<void> {
    for (const provider of this.registry.all()) {
      if (!provider.loadByFile) continue;
      // Готовый OCR файла меняет только файловые чанки `file_id`, не текстовые эпизоды чата.
      await this.apply(await provider.loadByFile(fileId), SEARCH_EMBED_PRIORITY.fresh, {
        scheduleChatBackfill: false,
      });
    }
  }

  /** Смена конфиденциальности/проекта или удаление письма: потоково переиндексирует сообщения беседы (ADR-0050, #1250, #1709). */
  async indexMessagesByLetter(letterId: string): Promise<void> {
    const provider = this.registry.get('message');
    if (!provider) return;
    if (provider.forEachByLetter) {
      await provider.forEachByLetter(letterId, (batch) => this.apply(batch));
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
      await provider.forEachByTask(taskId, (batch) => this.apply(batch));
      return;
    }
    if (provider.loadByTask) {
      await this.apply(await provider.loadByTask(taskId));
    }
  }

  /** Архивация/разархивация проекта: переиндексировать все его папки (`project_node`, #1395). */
  async indexNodesByProject(projectId: string): Promise<void> {
    await this.indexByProject('project_node', projectId);
  }

  /** Потоково переиндексирует сущности указанного типа, привязанные к проекту `projectId` (#1709). */
  async indexByProject(type: SearchSourceType, projectId: string): Promise<void> {
    const provider = this.registry.get(type);
    if (!provider) return;
    if (provider.forEachByProject) {
      await provider.forEachByProject(projectId, (batch) => this.apply(batch));
      return;
    }
    if (provider.loadByProject) {
      await this.apply(await provider.loadByProject(projectId));
    }
  }

  /** Каскад переиндексации дочерних сущностей проекта при смене `visibility` (`open` ↔ `secret`, W11-01, #1709). */
  async reindexProjectVisibilityCascade(projectId: string): Promise<void> {
    const cascadeTypes: readonly SearchSourceType[] = [
      'project_node',
      'task',
      'letter',
      'kb_page',
      'message',
    ];
    for (const type of cascadeTypes) {
      await this.indexByProject(type, projectId);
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

  /** Tombstone удаляет строку; остальные — upsert в одной транзакции пачки + синк `search_chunks`. */
  private async apply(
    documents: readonly SearchSourceDocument[],
    embedPriority: number = SEARCH_EMBED_PRIORITY.fresh,
    opts?: { scheduleChatBackfill?: boolean },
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
        await this.repository.apply(batch.rows.slice(offset, offset + APPLY_DOCS_BATCH_SIZE));
      }
    }

    if (batch.staleAttachmentChecks.length > 0 && this.chunksRepo) {
      if (typeof this.chunksRepo.deleteStaleAttachmentChunksBatch === 'function') {
        await this.chunksRepo.deleteStaleAttachmentChunksBatch(batch.staleAttachmentChecks);
      } else {
        for (const item of batch.staleAttachmentChecks) {
          await this.chunksRepo.deleteStaleAttachmentChunks(
            item.sourceType,
            item.sourceId,
            item.activeFileIds,
          );
        }
      }
    }

    if (batch.sourcesToEnqueue.length > 0 && this.embedQueue) {
      if (typeof this.embedQueue.enqueueSourcesBulk === 'function') {
        await this.embedQueue.enqueueSourcesBulk(batch.sourcesToEnqueue, embedPriority);
      } else {
        for (const item of batch.sourcesToEnqueue) {
          await this.embedQueue.enqueueSource(item.sourceType, item.sourceId, embedPriority);
        }
      }
    }

    for (let i = 0; i < batch.tombstones.length; i += TOMBSTONE_REMOVE_CONCURRENCY) {
      await Promise.all(
        batch.tombstones
          .slice(i, i + TOMBSTONE_REMOVE_CONCURRENCY)
          .map((t) => this.repository.remove(t.type, t.id, t.sourceUpdatedAt)),
      );
    }

    for (const [type, ids] of batch.deleteByType) {
      if (this.chunksRepo?.deleteBySources) {
        await this.chunksRepo.deleteBySources(type, ids);
      } else if (this.chunksRepo) {
        for (const id of ids) await this.chunksRepo.deleteBySource(type, id);
      }
    }
    if (batch.deletedOrConfMsgIds.length > 0) {
      await this.chunksRepo?.deleteMessageTextByMessageIds(batch.deletedOrConfMsgIds);
    }
    for (const conversationId of batch.confidentialConversations) {
      await this.chunksRepo?.deleteByConversation(conversationId);
    }
    for (const conversationId of batch.activeConversations) {
      if (!batch.confidentialConversations.has(conversationId)) {
        await this.embedQueue?.enqueueChatConversationBackfill(conversationId, embedPriority);
      }
    }
  }
}
