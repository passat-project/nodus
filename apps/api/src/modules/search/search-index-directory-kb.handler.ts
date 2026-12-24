import { DIRECTORY_EVENTS, KB_EVENTS } from '@nodus/contracts';

import type { SearchIndexRepository } from './search-index.repository.js';
import type { SearchIndexService } from './search-index.service.js';

/** Извлекает непустую строку из поля payload события. */
function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/** Извлекает массив непустых строк из поля payload события. */
function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item !== '');
}

/**
 * Обработчик outbox-событий справочника сотрудников и Базы знаний для проекции поиска.
 * Вынесен из `SearchIndexHandlers` ради лимита размера файлов (I5) без изменения логики.
 */
export async function handleDirectoryOrKbSearchEvent(
  index: SearchIndexService,
  eventType: string,
  payload: Record<string, unknown>,
  repository?: SearchIndexRepository,
): Promise<boolean> {
  switch (eventType) {
    case DIRECTORY_EVENTS.USER_CREATED:
    case DIRECTORY_EVENTS.USER_UPDATED:
    case DIRECTORY_EVENTS.USER_DEACTIVATED:
    case DIRECTORY_EVENTS.USER_ACTIVATED: {
      const userId = text(payload['userId']);
      if (userId) await index.indexIds('employee', [userId]);
      return true;
    }

    case DIRECTORY_EVENTS.USER_DELETED: {
      const userId = text(payload['userId']);
      if (userId) await index.removeIds('employee', [userId]);
      return true;
    }

    case DIRECTORY_EVENTS.DEPARTMENT_UPDATED:
    case DIRECTORY_EVENTS.DEPARTMENT_ARCHIVED: {
      const departmentId = text(payload['departmentId']);
      if (departmentId) await index.indexByDepartment(departmentId);
      return true;
    }

    case DIRECTORY_EVENTS.DEPARTMENT_DELETED: {
      const userIds = stringArray(payload['userIds']);
      if (userIds.length > 0) await index.indexIds('employee', userIds);
      return true;
    }

    case DIRECTORY_EVENTS.POSITION_UPDATED: {
      const fields = Array.isArray(payload['changedFields']) ? payload['changedFields'] : [];
      if (fields.includes('holders')) {
        const userIds = stringArray(payload['userIds']);
        if (userIds.length > 0) await index.indexIds('employee', userIds);
        const targetId = text(payload['targetId']);
        if (targetId) await index.indexByPosition(targetId);
      }
      const positionId = text(payload['positionId']);
      if (positionId) await index.indexByPosition(positionId);
      return true;
    }

    case DIRECTORY_EVENTS.POSITION_DELETED: {
      const positionId = text(payload['positionId']);
      if (positionId) await index.indexByPosition(positionId);
      return true;
    }

    case KB_EVENTS.PAGE_CREATED:
    case KB_EVENTS.PAGE_UPDATED:
    case KB_EVENTS.PAGE_PUBLISHED:
    case KB_EVENTS.PAGE_MOVED:
    case KB_EVENTS.PAGE_ARCHIVED:
    case KB_EVENTS.PAGE_RESTORED: {
      const clearTombstones = eventType !== KB_EVENTS.PAGE_ARCHIVED;
      const ids = stringArray(payload['affectedPageIds']);
      const targetIds =
        ids.length > 0 ? ids : ([text(payload['pageId'])].filter(Boolean) as string[]);
      if (targetIds.length > 0) {
        // При архивации статей сохраняем связанные `file_id` до сноса связей (ADR-0050, #1833).
        const linkedBefore =
          eventType === KB_EVENTS.PAGE_ARCHIVED &&
          typeof repository?.findLinkedFileIdsBySources === 'function'
            ? await repository.findLinkedFileIdsBySources('kb_page', targetIds)
            : [];
        await index.indexIds(
          'kb_page',
          targetIds,
          clearTombstones ? { clearTombstones: true } : undefined,
        );
        if (linkedBefore.length > 0) await index.indexIds('file', linkedBefore);
      }
      return true;
    }

    case KB_EVENTS.PAGE_DELETED: {
      const ids = stringArray(payload['affectedPageIds']);
      const pageId = text(payload['pageId']);
      const toRemove = ids.length > 0 ? ids : pageId ? [pageId] : [];
      if (toRemove.length > 0) {
        const linkedBefore =
          typeof repository?.findLinkedFileIdsBySources === 'function'
            ? await repository.findLinkedFileIdsBySources('kb_page', toRemove)
            : [];
        await index.removeIds('kb_page', toRemove);
        if (linkedBefore.length > 0) await index.indexIds('file', linkedBefore);
      }
      return true;
    }

    case KB_EVENTS.SPACE_ARCHIVED: {
      const spaceId = text(payload['spaceId']);
      if (spaceId) {
        const linkedBefore =
          typeof repository?.findLinkedFileIdsBySpace === 'function'
            ? await repository.findLinkedFileIdsBySpace(spaceId)
            : [];
        await index.removeBySpace(spaceId);
        if (linkedBefore.length > 0) await index.indexIds('file', linkedBefore);
      }
      return true;
    }

    case KB_EVENTS.SPACE_RESTORED: {
      const spaceId = text(payload['spaceId']);
      if (spaceId) await index.indexBySpace(spaceId, { clearTombstones: true });
      return true;
    }

    case KB_EVENTS.SPACE_UPDATED: {
      const spaceId = text(payload['spaceId']);
      if (!spaceId) return true;
      const spaceFields = stringArray(payload['fields']);
      const indexRelevant =
        spaceFields.length === 0 ||
        spaceFields.some(
          (f) => f === 'archivedAt' || f === 'projectId' || f === 'kind' || f === 'readMode',
        );
      if (indexRelevant) await index.indexBySpace(spaceId);
      return true;
    }

    default:
      return false;
  }
}
