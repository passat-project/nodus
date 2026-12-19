import { Inject, Injectable, Optional } from '@nestjs/common';
import type { SearchSourceType } from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import { SearchSourceRegistry } from '../../core/ports/search-source.registry.js';
import {
  SEARCH_SOURCE_LIMITS,
  type SearchSourceDocument,
} from '../../core/ports/search-source.port.js';
import { CHAT_EPISODE_READER, type ChatEpisodeReader } from '../chat/chat-episode-reader.port.js';
import { SearchChunksRepository } from './chunks/search-chunks.repository.js';
import {
  CHAT_EMBED_DEBOUNCE_MS,
  CHAT_EMBED_EDIT_DEBOUNCE_MS,
  SEARCH_EMBED_PRIORITY,
  SearchEmbedQueue,
} from './chunks/search-embed.queue.js';
import { SearchIndexRepository } from './search-index.repository.js';
import { clampSearchText } from './search-text.js';

/** Режим пересборки эпизода/треда чата для события сообщения (#1269). */
export type ChatMessageEventKind = 'created' | 'edited' | 'deleted';

/** Типы сущностей, способных нести файловые вложения в `search_chunks` (письма, сообщения, БЗ, задачи). */
const ATTACHMENT_BEARING_TYPES = new Set<SearchSourceType>([
  'letter',
  'message',
  'kb_page',
  'task',
]);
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
      // Готовый OCR файла меняет только файловые чанки `file_id`, не текстовые эпизоды чата.
      await this.apply(await provider.loadByFile(fileId), SEARCH_EMBED_PRIORITY.fresh, {
        scheduleChatBackfill: false,
      });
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

  /** Архивация/разархивация проекта: переиндексировать все его папки (`project_node`, #1395). */
  async indexNodesByProject(projectId: string): Promise<void> {
    const provider = this.registry.get('project_node');
    if (!provider?.loadByProject) return;
    await this.apply(await provider.loadByProject(projectId));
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

  /** Удаление беседы администратором (#1688): сносит документы, чанки и состояние бэкфилла беседы. */
  async removeByConversation(conversationId: string): Promise<void> {
    await this.repository.removeByConversation(conversationId);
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
    this.logger.info({ type, processed }, 'Search source scan finished');
    return processed;
  }

  /** Tombstone удаляет строку; остальные — upsert в одной транзакции пачки + синк `search_chunks`. */
  private async apply(
    documents: readonly SearchSourceDocument[],
    embedPriority: number = SEARCH_EMBED_PRIORITY.fresh,
    opts?: { scheduleChatBackfill?: boolean },
  ): Promise<void> {
    const scheduleChatBackfill = opts?.scheduleChatBackfill ?? true;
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
    // Применяем upsert `search_documents` пачками по 100 строк (защита от долгих транзакций
    // при массовой смене конфиденциальности большой беседы письма/задачи, #1269).
    if (rows.length === 0) {
      await this.repository.apply([]);
    } else {
      for (let offset = 0; offset < rows.length; offset += APPLY_DOCS_BATCH_SIZE) {
        await this.repository.apply(rows.slice(offset, offset + APPLY_DOCS_BATCH_SIZE));
      }
    }

    const confidentialConversations = new Set<string>();
    const activeConversations = new Set<string>();
    const deleteByType = new Map<SearchSourceType, string[]>();
    const deletedOrConfMsgIds: string[] = [];
    const tombstones: Array<{ type: SearchSourceType; id: string; sourceUpdatedAt: Date }> = [];

    const addDelete = (type: SearchSourceType, id: string): void => {
      const list = deleteByType.get(type);
      if (list) list.push(id);
      else deleteByType.set(type, [id]);
      if (type === 'message') deletedOrConfMsgIds.push(id);
    };

    for (const document of documents) {
      if ('deleted' in document) {
        addDelete(document.type, document.id);
        tombstones.push({
          type: document.type,
          id: document.id,
          sourceUpdatedAt: document.sourceUpdatedAt,
        });
      } else if (document.confidential) {
        // ADR-0050 (#1251, #1269): для конфиденциальной беседы сносим её единым `deleteByConversation` без тройного DELETE.
        if (document.type === 'message' && document.conversationId) {
          confidentialConversations.add(document.conversationId);
        } else {
          addDelete(document.type, document.id);
        }
      } else {
        const attachmentFileIds = document.attachmentFileIds ?? [];
        // Удаляем осиротевшие файловые чанки для типов-носителей вложений (пропуск только при `backfill`,
        // чтобы в живой обработке `TEXT_PURGED` для ≥ 2 сообщений старые чанки гарантированно сносились, ADR-0050).
        const skipEmptyBulkMessage =
          document.type === 'message' &&
          attachmentFileIds.length === 0 &&
          embedPriority === SEARCH_EMBED_PRIORITY.backfill;
        if (ATTACHMENT_BEARING_TYPES.has(document.type) && !skipEmptyBulkMessage) {
          await this.chunksRepo?.deleteStaleAttachmentChunks(
            document.type,
            document.id,
            attachmentFileIds,
          );
        }
        if (document.type === 'message') {
          // Вложения сообщения индексируются сразу, текстовые эпизоды — отдельно (#1269).
          if (attachmentFileIds.length > 0) {
            await this.embedQueue?.enqueueSource('message', document.id, embedPriority);
          }
          if (scheduleChatBackfill && document.conversationId) {
            activeConversations.add(document.conversationId);
          }
        } else {
          await this.embedQueue?.enqueueSource(document.type, document.id, embedPriority);
        }
      }
    }

    for (let i = 0; i < tombstones.length; i += TOMBSTONE_REMOVE_CONCURRENCY) {
      await Promise.all(
        tombstones
          .slice(i, i + TOMBSTONE_REMOVE_CONCURRENCY)
          .map((t) => this.repository.remove(t.type, t.id, t.sourceUpdatedAt)),
      );
    }

    // Батчевая очистка `search_chunks` без `2 × N` последовательных запросов в цикле (#1269).
    for (const [type, ids] of deleteByType) {
      if (this.chunksRepo?.deleteBySources) {
        await this.chunksRepo.deleteBySources(type, ids);
      } else if (this.chunksRepo) {
        for (const id of ids) await this.chunksRepo.deleteBySource(type, id);
      }
    }
    if (deletedOrConfMsgIds.length > 0) {
      await this.chunksRepo?.deleteMessageTextByMessageIds(deletedOrConfMsgIds);
    }
    for (const conversationId of confidentialConversations) {
      await this.chunksRepo?.deleteByConversation(conversationId);
    }
    for (const conversationId of activeConversations) {
      if (!confidentialConversations.has(conversationId)) {
        await this.embedQueue?.enqueueChatConversationBackfill(conversationId, embedPriority);
      }
    }
  }
}
