/**
 * Подписчики доменных событий для обновления поискового индекса (I5: превышает
 * ориентир 300 строк как единый плоский реестр лёгких хендлеров по доменам).
 */
import { Injectable, Optional } from '@nestjs/common';
import {
  CHAT_EVENTS,
  CORRESPONDENCE_EVENTS,
  DIRECTORY_EVENTS,
  FILE_EVENTS,
  KB_EVENTS,
  PROJECT_EVENTS,
  SYSTEM_FIELD_IDS,
  TASK_EVENTS,
  type DomainEvent,
  type SearchSourceType,
} from '@nodus/contracts';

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
      case TASK_EVENTS.TYPE_CHANGED:
        return this.one('task', text(payload['taskId']));

      case TASK_EVENTS.UPDATED:
      case TASK_EVENTS.DELETED: {
        const taskId = text(payload['taskId']);
        if (!taskId) return;
        await this.index.indexIds('task', [taskId]);
        const changedFields = stringArray(payload['fields']);
        // ADR-0050 (#1251, #1264, #1709): смена конфиденциальности, проекта или удаление задачи
        // переиндексирует сообщения её беседы (сносит или восстанавливает чанки).
        if (
          event.type === TASK_EVENTS.DELETED ||
          typeof payload['confidential'] === 'boolean' ||
          changedFields.includes('confidential') ||
          changedFields.includes('projectId')
        ) {
          await this.index.indexMessagesByTask(taskId);
        }
        return;
      }

      // Полное удаление беседы администратором (#1688): сносим чанки, документы и состояние бэкфилла.
      case CHAT_EVENTS.CONVERSATION_DELETED: {
        const conversationId = text(payload['conversationId']);
        if (!conversationId) return;
        await this.repository?.removeByConversation(conversationId);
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
        await this.index.indexIds('letter', [letterId]);
        // ADR-0050 (#1250, #1251, #1264, #1269): `LETTER_UPDATED` несёт `changes: [{ field, from, to }]`;
        // при наличии `changes` реагируем только на реальное изменение `confidential`, избегая лишнего
        // бэкфилла беседы при правке темы с `confidential: false` в payload.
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
        if (
          event.type === CORRESPONDENCE_EVENTS.LETTER_DELETED ||
          confidentialToggled ||
          projectChanged
        ) {
          if (
            event.type === CORRESPONDENCE_EVENTS.LETTER_DELETED ||
            markedConfidential ||
            projectChanged
          ) {
            const fileIds = stringArray(payload['fileIds']);
            if (fileIds.length > 0) await this.index.removeByFileIds(fileIds);
          }
          await this.index.indexMessagesByLetter(letterId);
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
          await this.index.indexByProject('task', projectId);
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

      case DIRECTORY_EVENTS.USER_CREATED:
      case DIRECTORY_EVENTS.USER_UPDATED:
      case DIRECTORY_EVENTS.USER_DEACTIVATED:
      case DIRECTORY_EVENTS.USER_ACTIVATED:
        return this.one('employee', text(payload['userId']));

      case DIRECTORY_EVENTS.USER_DELETED: {
        // Приглашение истекло/отменено, строку удалили (#101): убираем
        // документ из выдачи, а не индексируем пустоту.
        const userId = text(payload['userId']);
        if (userId) await this.index.removeIds('employee', [userId]);
        return;
      }

      case DIRECTORY_EVENTS.DEPARTMENT_UPDATED:
      case DIRECTORY_EVENTS.DEPARTMENT_ARCHIVED: {
        // Архивное событие — историческое (после #881 архив не эмитится), но
        // в outbox могут быть записи прошлых периодов: обработчик остаётся.
        const departmentId = text(payload['departmentId']);
        if (departmentId) await this.index.indexByDepartment(departmentId);
        return;
      }

      case DIRECTORY_EVENTS.DEPARTMENT_DELETED: {
        // Строка подразделения исчезла: переиндексируем прямых сотрудников,
        // переехавших к родителю (уволенные дадут tombstone).
        const userIds = Array.isArray(payload['userIds'])
          ? payload['userIds'].filter((id): id is string => typeof id === 'string')
          : [];
        if (userIds.length > 0) await this.index.indexIds('employee', userIds);
        return;
      }

      case DIRECTORY_EVENTS.POSITION_UPDATED: {
        // Переназначение (`changedFields=['holders']`): держатели у старой
        // должности уже новые — обновляем и по userIds, и по целевой
        // должности (план #952 §6).
        const fields = Array.isArray(payload['changedFields']) ? payload['changedFields'] : [];
        const holders = fields.includes('holders');
        if (holders) {
          const userIds = Array.isArray(payload['userIds'])
            ? payload['userIds'].filter((id): id is string => typeof id === 'string')
            : [];
          if (userIds.length > 0) await this.index.indexIds('employee', userIds);
          const targetId = text(payload['targetId']);
          if (targetId) await this.index.indexByPosition(targetId);
        }
        const positionId = text(payload['positionId']);
        if (positionId) await this.index.indexByPosition(positionId);
        return;
      }

      case DIRECTORY_EVENTS.POSITION_DELETED: {
        const positionId = text(payload['positionId']);
        if (positionId) await this.index.indexByPosition(positionId);
        return;
      }

      case KB_EVENTS.PAGE_CREATED:
      case KB_EVENTS.PAGE_UPDATED:
      case KB_EVENTS.PAGE_PUBLISHED:
      case KB_EVENTS.PAGE_MOVED:
      case KB_EVENTS.PAGE_ARCHIVED:
      case KB_EVENTS.PAGE_RESTORED: {
        const clearTombstones = event.type !== KB_EVENTS.PAGE_ARCHIVED;
        const ids = stringArray(payload['affectedPageIds']);
        if (ids.length > 0) {
          await this.index.indexIds(
            'kb_page',
            ids,
            clearTombstones ? { clearTombstones: true } : undefined,
          );
        } else {
          const pageId = text(payload['pageId']);
          if (pageId) {
            await this.index.indexIds(
              'kb_page',
              [pageId],
              clearTombstones ? { clearTombstones: true } : undefined,
            );
          }
        }
        return;
      }

      case KB_EVENTS.PAGE_DELETED: {
        const ids = stringArray(payload['affectedPageIds']);
        const pageId = text(payload['pageId']);
        const toRemove = ids.length > 0 ? ids : pageId ? [pageId] : [];
        if (toRemove.length > 0) await this.index.removeIds('kb_page', toRemove);
        return;
      }

      case KB_EVENTS.SPACE_ARCHIVED: {
        const spaceId = text(payload['spaceId']);
        if (spaceId) await this.index.removeBySpace(spaceId);
        return;
      }

      case KB_EVENTS.SPACE_RESTORED: {
        const spaceId = text(payload['spaceId']);
        if (spaceId) await this.index.indexBySpace(spaceId, { clearTombstones: true });
        return;
      }

      case KB_EVENTS.SPACE_UPDATED: {
        const spaceId = text(payload['spaceId']);
        if (!spaceId) return;
        const spaceFields = stringArray(payload['fields']);
        // Не переиндексируем всю базу знаний при смене оформления/описания (W11-08, #1709):
        // переиндексация нужна только при изменении видимости/архива/привязки или при отсутствии `fields`.
        const indexRelevant =
          spaceFields.length === 0 ||
          spaceFields.some(
            (f) => f === 'archivedAt' || f === 'projectId' || f === 'kind' || f === 'readMode',
          );
        if (indexRelevant) await this.index.indexBySpace(spaceId);
        return;
      }

      default:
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
