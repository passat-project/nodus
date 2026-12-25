/**
 * Подписчики доменных событий для обновления поискового индекса (I5: превышает
 * ориентир 300 строк как единый плоский реестр лёгких хендлеров по доменам).
 */
import { Injectable, Optional } from '@nestjs/common';
import {
  CHAT_EVENTS,
  CORRESPONDENCE_EVENTS,
  FILE_EVENTS,
  PROJECT_EVENTS,
  SYSTEM_FIELD_IDS,
  TASK_EVENTS,
  type DomainEvent,
  type SearchSourceType,
} from '@nodus/contracts';

import { handleDirectoryOrKbSearchEvent } from './search-index-directory-kb.handler.js';
import { SearchIndexRepository } from './search-index.repository.js';
import { SearchIndexService } from './search-index.service.js';

/**
 * Обработчики outbox → проекция поиска (#952, Р6): один runner на все
 * источники, по одному классу-подписчику на группу событий (`eventTypes` на
 * типе конструктора — аддитивное расширение O1, диспетчер понимает).
 *
 * Индексация точечная: событие несёт id, провайдер модуля-владельца читает
 * актуальное состояние сам. Обработчик обязан быть идемпотентным (at-least-
 * once): upsert по версии это обеспечивает.
 */
@Injectable()
export class SearchIndexRunner {
  constructor(
    private readonly index: SearchIndexService,
    @Optional() private readonly repository?: SearchIndexRepository,
  ) {}

  async run(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const payload = event.payload;
    switch (event.type) {
      case TASK_EVENTS.CREATED:
      case TASK_EVENTS.ASSIGNED:
      case TASK_EVENTS.PARTICIPANTS_CHANGED:
      case TASK_EVENTS.STAGE_CHANGED:
      case TASK_EVENTS.STATUS_CHANGED:
      case TASK_EVENTS.TYPE_CHANGED:
      case TASK_EVENTS.ATTACHMENT_ADDED:
      case TASK_EVENTS.ATTACHMENT_UPDATED:
        return this.one('task', text(payload['taskId']));
      case TASK_EVENTS.ATTACHMENT_REMOVED: {
        const taskId = text(payload['taskId']);
        const fileId = text(payload['fileId']);
        if (taskId) await this.index.indexIds('task', [taskId]);
        if (fileId) await this.index.indexIds('file', [fileId]);
        return;
      }
      case TASK_EVENTS.UPDATED:
      case TASK_EVENTS.DELETED: {
        const taskId = text(payload['taskId']);
        if (!taskId) return;
        const changedFields = stringArray(payload['fields']);
        const needsCascade =
          event.type === TASK_EVENTS.DELETED ||
          typeof payload['confidential'] === 'boolean' ||
          changedFields.includes('confidential') ||
          changedFields.includes('projectId');
        // Собираем связанные файлы ДО удаления/переиндексации задачи, чтобы tombstone не обнулил список (#1833).
        const linkedBefore =
          needsCascade && typeof this.repository?.findLinkedFileIdsBySource === 'function'
            ? await this.repository.findLinkedFileIdsBySource('task', taskId)
            : [];
        await this.index.indexIds('task', [taskId]);
        // ADR-0050 (#1251, #1264, #1709): смена конфиденциальности, проекта или удаление задачи
        // переиндексирует сообщения её беседы (сносит или восстанавливает чанки) и связанные файлы.
        if (needsCascade) {
          await this.index.indexMessagesByTask(taskId);
          await this.index.indexLinkedFilesForSource?.('task', taskId, linkedBefore);
        }
        return;
      }

      // Полное удаление беседы владельцем или администратором (#1688, #1833, #1876): сохраняем связанные file_id до сноса,
      // чтобы пересчитать confidential/ai_excluded разделяемых файлов после удаления сообщений.
      case CHAT_EVENTS.CONVERSATION_DELETED: {
        const conversationId = text(payload['conversationId']);
        if (!conversationId) return;
        const linkedBefore =
          typeof this.repository?.findLinkedFileIdsByConversation === 'function'
            ? await this.repository.findLinkedFileIdsByConversation(conversationId)
            : [];
        await this.repository?.removeByConversation(conversationId);
        if (linkedBefore.length > 0) await this.index.indexIds('file', linkedBefore);
        return;
      }

      // События чата (#1269): FTS и вложения обновляются сразу, текстовые эпизоды — с debounce.
      case CHAT_EVENTS.MESSAGE_SENT: {
        const messageId = text(payload['messageId']);
        if (!messageId) return;
        return this.index.indexMessageEvent(messageId, 'created', {
          conversationId: text(payload['conversationId']),
          threadRootId: text(payload['threadRootId']),
        });
      }
      case CHAT_EVENTS.MESSAGE_EDITED:
      case CHAT_EVENTS.POLL_EDITED: {
        const messageId = text(payload['messageId']);
        if (!messageId) return;
        return this.index.indexMessageEvent(messageId, 'edited', {
          conversationId: text(payload['conversationId']),
          threadRootId: text(payload['threadRootId']),
        });
      }
      case CHAT_EVENTS.MESSAGE_DELETED: {
        const messageId = text(payload['messageId']);
        if (!messageId) return;
        return this.index.indexMessageEvent(messageId, 'deleted', {
          conversationId: text(payload['conversationId']),
        });
      }

      // Готовая расшифровка голосового (#1241, #1269): режим `'edited'` даёт точечный `pivotMessageId`
      // и пересобирает тред, если голосовое было корнем треда (работает даже для старых сообщений).
      case CHAT_EVENTS.VOICE_TRANSCRIBED: {
        if (payload['transcriptStatus'] !== 'ready') return;
        const messageId = text(payload['messageId']);
        if (!messageId) return;
        return this.index.indexMessageEvent(messageId, 'edited', {
          conversationId: text(payload['conversationId']),
        });
      }

      case CORRESPONDENCE_EVENTS.LETTER_RECEIVED:
      case CORRESPONDENCE_EVENTS.LETTER_REGISTERED:
      case CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED:
      case CORRESPONDENCE_EVENTS.LETTER_SENT:
      case CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED:
      case CORRESPONDENCE_EVENTS.LETTER_RELATIONS_CHANGED:
        return this.one('letter', text(payload['letterId']));

      case CORRESPONDENCE_EVENTS.LETTER_UPDATED:
      case CORRESPONDENCE_EVENTS.LETTER_DELETED: {
        const letterId = text(payload['letterId']);
        if (!letterId) return;
        const rawChanges = Array.isArray(payload['changes']) ? payload['changes'] : null;
        const confidentialChange = rawChanges?.find(
          (c): c is { field?: unknown; to?: unknown } =>
            typeof c === 'object' &&
            c !== null &&
            (c as { field?: unknown }).field === 'confidential',
        );
        const letterFields = stringArray(payload['fields']);
        const projectChanged = rawChanges
          ? rawChanges.some(
              (c) =>
                typeof c === 'object' &&
                c !== null &&
                (c as { field?: unknown }).field === 'projectId',
            )
          : letterFields.includes('projectId');
        const confidentialToggled = rawChanges
          ? confidentialChange !== undefined
          : typeof payload['confidential'] === 'boolean' || letterFields.includes('confidential');
        const markedConfidential = rawChanges
          ? confidentialChange?.to === true || confidentialChange?.to === 'true'
          : payload['confidential'] === true;
        const needsCascade =
          event.type === CORRESPONDENCE_EVENTS.LETTER_DELETED ||
          confidentialToggled ||
          projectChanged;
        // Сохраняем связанные `file_id` ДО переиндексации/tombstone письма (#1833).
        const linkedBefore =
          needsCascade && typeof this.repository?.findLinkedFileIdsBySource === 'function'
            ? await this.repository.findLinkedFileIdsBySource('letter', letterId)
            : [];
        await this.index.indexIds('letter', [letterId]);
        if (needsCascade) {
          const fileIds = [...new Set([...stringArray(payload['fileIds']), ...linkedBefore])];
          if (
            event.type === CORRESPONDENCE_EVENTS.LETTER_DELETED ||
            markedConfidential ||
            projectChanged
          ) {
            if (fileIds.length > 0) await this.index.removeByFileIds(fileIds);
          }
          await this.index.indexMessagesByLetter(letterId);
          await this.index.indexLinkedFilesForSource?.('letter', letterId, fileIds);
        }
        return;
      }

      // Готовый текст/OCR вложения (#1246, #1264) обновляет поисковую проекцию (в т.ч. при 0 страниц v2).
      case FILE_EVENTS.TEXT_EXTRACTED: {
        const fileId = text(payload['fileId']);
        if (fileId) await this.index.indexByFile(fileId);
        return;
      }

      // Очистка кэша текста (ADR-0050, #1264, #1269): сносим чанки по `fileIds`, обновляем `attachment_file_ids`
      // в `search_documents` (сериализуется с `FOR SHARE OF d` в `syncSourceChunks`) и выполняем повторный
      // контрольный снос по `fileIds` — закрывает оба окна гонки при пересланных вложениях.
      case FILE_EVENTS.TEXT_PURGED: {
        const fileIds = stringArray(payload['fileIds']);
        if (fileIds.length > 0) {
          await this.index.removeByFileIds(fileIds);
          for (const fileId of fileIds) {
            await this.index.indexByFile(fileId);
          }
          await this.index.removeByFileIds(fileIds);
        }
        return;
      }

      // События жизненного цикла файлов (#1833): новая версия, корзина, восстановление, физическое удаление.
      case FILE_EVENTS.VERSION_CREATED: {
        const fileId = text(payload['fileId']);
        if (fileId) await this.index.indexIds('file', [fileId]);
        return;
      }
      case FILE_EVENTS.TRASHED: {
        const fileIds = stringArray(payload['fileIds']);
        if (fileIds.length > 0) await this.index.indexIds('file', fileIds);
        return;
      }
      case FILE_EVENTS.RESTORED: {
        const fileIds = stringArray(payload['fileIds']);
        if (fileIds.length > 0) {
          await this.index.indexIds('file', fileIds, { clearTombstones: true });
        }
        return;
      }
      case FILE_EVENTS.PURGED: {
        const fileIds = stringArray(payload['fileIds']);
        if (fileIds.length > 0) {
          await this.index.removeIds('file', fileIds);
          await this.repository?.deleteDocumentFilesByFileIds?.(fileIds);
        }
        return;
      }

      case PROJECT_EVENTS.CREATED:
        return this.one('project', text(payload['projectId']));

      case PROJECT_EVENTS.UPDATED: {
        const projectId = text(payload['projectId']);
        if (!projectId) return;
        await this.index.indexIds('project', [projectId]);
        const projectFields = stringArray(payload['fields']);
        // При смене видимости (`open` ↔ `secret`) проекта каскадно обновляем все дочерние сущности
        // (`project_node`, `task`, `letter`, `kb_page`, `message`), синхронно очищая чанки (W11-01, #1709).
        if (projectFields.includes('visibility') || typeof payload['visibility'] === 'string') {
          await this.index.reindexProjectVisibilityCascade(projectId);
          return;
        }
        if (
          typeof payload['archived'] === 'boolean' ||
          projectFields.includes('status') ||
          projectFields.includes('archivedAt')
        ) {
          await (payload['archived'] === true
            ? this.index.indexNodesByProject(projectId)
            : this.index.indexNodesByProject(projectId, { clearTombstones: true }));
        }
        // Смена системного атрибута «Шифр» проекта обновляет `payload.code`/`keywords` у его задач (#1774).
        if (
          projectFields.includes(`cf.${SYSTEM_FIELD_IDS.projectCode}`) ||
          projectFields.includes('code') ||
          'code' in payload
        ) {
          await this.index.indexByProject('task', projectId, { syncLinkedFiles: false });
        }
        return;
      }

      case PROJECT_EVENTS.NODE_CREATED:
      case PROJECT_EVENTS.NODE_UPDATED:
        return this.one('project_node', text(payload['nodeId']));

      case PROJECT_EVENTS.NODE_DELETED: {
        const nodeId = text(payload['nodeId']);
        if (nodeId) await this.index.removeIds('project_node', [nodeId]);
        return;
      }

      default:
        await handleDirectoryOrKbSearchEvent(this.index, event.type, payload, this.repository);
        return;
    }
  }

  private async one(type: SearchSourceType, id: string | null): Promise<void> {
    if (id) await this.index.indexIds(type, [id]);
  }
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/** Извлекает непустые строки из поля массива payload события. */
function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item !== '');
}
