import { Injectable } from '@nestjs/common';
import {
  CHAT_EVENTS,
  CORRESPONDENCE_EVENTS,
  DIRECTORY_EVENTS,
  FILE_EVENTS,
  KB_EVENTS,
  PROJECT_EVENTS,
  TASK_EVENTS,
  type DomainEvent,
  type SearchSourceType,
} from '@nodus/contracts';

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
  constructor(private readonly index: SearchIndexService) {}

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
        // ADR-0050 (#1251, #1264): смена конфиденциальности (в обе стороны!) или удаление задачи
        // переиндексирует сообщения её беседы (сносит или восстанавливает чанки).
        if (
          event.type === TASK_EVENTS.DELETED ||
          typeof payload['confidential'] === 'boolean' ||
          changedFields.includes('confidential')
        ) {
          await this.index.indexMessagesByTask(taskId);
        }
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
        const confidentialToggled = rawChanges
          ? confidentialChange !== undefined
          : typeof payload['confidential'] === 'boolean' || letterFields.includes('confidential');
        const markedConfidential = rawChanges
          ? confidentialChange?.to === true || confidentialChange?.to === 'true'
          : payload['confidential'] === true;
        if (event.type === CORRESPONDENCE_EVENTS.LETTER_DELETED || confidentialToggled) {
          if (event.type === CORRESPONDENCE_EVENTS.LETTER_DELETED || markedConfidential) {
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
        // При архивации/разархивации проекта его папки синхронно получают tombstone или возвращаются в индекс (#1395).
        if (
          typeof payload['archived'] === 'boolean' ||
          projectFields.includes('status') ||
          projectFields.includes('archivedAt')
        ) {
          await this.index.indexNodesByProject(projectId);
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
        const ids = stringArray(payload['affectedPageIds']);
        if (ids.length > 0) {
          await this.index.indexIds('kb_page', ids);
        } else {
          await this.one('kb_page', text(payload['pageId']));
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

      case KB_EVENTS.SPACE_RESTORED:
      case KB_EVENTS.SPACE_UPDATED: {
        const spaceId = text(payload['spaceId']);
        if (spaceId) await this.index.indexBySpace(spaceId);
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

/** Один класс-подписчик на группу типов событий (диспетчер читает
 *  `eventTypes`). Имя класса уникально (#556): диспетчер различает
 *  обработчиков по `constructor.name` в журнале доставок и в error-логах. */
const handlerFor = (name: string, eventTypes: readonly string[]) => {
  @Injectable()
  class Handler {
    static readonly eventTypes = eventTypes;
    constructor(readonly runner: SearchIndexRunner) {}
    handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
      return this.runner.run(event);
    }
  }
  Object.defineProperty(Handler, 'name', { value: name });
  return Handler;
};

export const SearchIndexTaskHandler = handlerFor('SearchIndexTaskHandler', [
  TASK_EVENTS.CREATED,
  TASK_EVENTS.UPDATED,
  TASK_EVENTS.ASSIGNED,
  TASK_EVENTS.PARTICIPANTS_CHANGED,
  TASK_EVENTS.TYPE_CHANGED,
  TASK_EVENTS.DELETED,
]);

export const SearchIndexMessageHandler = handlerFor('SearchIndexMessageHandler', [
  CHAT_EVENTS.MESSAGE_SENT,
  CHAT_EVENTS.MESSAGE_EDITED,
  CHAT_EVENTS.MESSAGE_DELETED,
  CHAT_EVENTS.POLL_EDITED,
  CHAT_EVENTS.VOICE_TRANSCRIBED,
]);

export const SearchIndexLetterHandler = handlerFor('SearchIndexLetterHandler', [
  CORRESPONDENCE_EVENTS.LETTER_RECEIVED,
  CORRESPONDENCE_EVENTS.LETTER_REGISTERED,
  CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED,
  CORRESPONDENCE_EVENTS.LETTER_SENT,
  CORRESPONDENCE_EVENTS.LETTER_UPDATED,
  CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
  // Номера приложенных писем лежат в body (провайдер) — смена связей
  // обязана переиндексировать источник (code-reviewer #952).
  CORRESPONDENCE_EVENTS.LETTER_RELATIONS_CHANGED,
  CORRESPONDENCE_EVENTS.LETTER_DELETED,
  FILE_EVENTS.TEXT_EXTRACTED,
  FILE_EVENTS.TEXT_PURGED,
]);

export const SearchIndexProjectHandler = handlerFor('SearchIndexProjectHandler', [
  PROJECT_EVENTS.CREATED,
  PROJECT_EVENTS.UPDATED,
  PROJECT_EVENTS.NODE_CREATED,
  PROJECT_EVENTS.NODE_UPDATED,
  PROJECT_EVENTS.NODE_DELETED,
]);

export const SearchIndexDirectoryHandler = handlerFor('SearchIndexDirectoryHandler', [
  DIRECTORY_EVENTS.USER_CREATED,
  DIRECTORY_EVENTS.USER_UPDATED,
  DIRECTORY_EVENTS.USER_DEACTIVATED,
  DIRECTORY_EVENTS.USER_ACTIVATED,
  DIRECTORY_EVENTS.USER_DELETED,
  DIRECTORY_EVENTS.DEPARTMENT_UPDATED,
  DIRECTORY_EVENTS.DEPARTMENT_ARCHIVED,
  DIRECTORY_EVENTS.DEPARTMENT_DELETED,
  DIRECTORY_EVENTS.POSITION_UPDATED,
  DIRECTORY_EVENTS.POSITION_DELETED,
]);

/** Подписчик событий модуля «База знаний» для актуализации поисковой проекции (#1208). */
export const SearchIndexKbHandler = handlerFor('SearchIndexKbHandler', [
  KB_EVENTS.PAGE_CREATED,
  KB_EVENTS.PAGE_UPDATED,
  KB_EVENTS.PAGE_PUBLISHED,
  KB_EVENTS.PAGE_MOVED,
  KB_EVENTS.PAGE_ARCHIVED,
  KB_EVENTS.PAGE_RESTORED,
  KB_EVENTS.PAGE_DELETED,
  KB_EVENTS.SPACE_ARCHIVED,
  KB_EVENTS.SPACE_RESTORED,
  KB_EVENTS.SPACE_UPDATED,
]);
