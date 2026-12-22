import type { QueryClient } from '@tanstack/react-query';
import { companyFiltersChangedPayloadSchema, VIEWS_BROADCAST_EVENTS } from '@nodus/contracts';

import { savedViewsKeys } from '../views/list-ext/saved-views-api.js';
import type { KeyBatcher } from './invalidation-batcher.js';

const VIEWS_EVENTS_SET = new Set<string>(VIEWS_BROADCAST_EVENTS);
/** Маркер префикса для инвалидации всех `workspace` одной сущности (сохраняет коалесинг батчера). */
const WORKSPACE_ENTITY_MARKER = 'workspace-entity';

/** Если ключ является маркером сущности — инвалидирует только её `workspace` и возвращает `true`. */
export function flushViewsWorkspaceEntityKey(
  queryClient: QueryClient,
  key: readonly unknown[],
): boolean {
  if (key[0] !== savedViewsKeys.all[0] || key[1] !== WORKSPACE_ENTITY_MARKER) return false;
  const entity = key[2];
  void queryClient.invalidateQueries({
    queryKey: ['views', 'workspace'],
    predicate: (q) => q.queryKey[3] === entity,
  });
  return true;
}

/**
 * Инвалидация кэша фильтров по WS-событию `views.company_filters_changed` (#1319, #1744):
 * когда Администратор меняет общий фильтр или жмёт «Применить для всех», у всех
 * онлайн-сотрудников перечитывается затронутый `workspace` (и каталоги при `kind === 'filter'`) без F5.
 */
export function pushViewsKeys(batcher: KeyBatcher, type: string, payload?: unknown): boolean {
  if (!VIEWS_EVENTS_SET.has(type)) return false;
  const parsed = companyFiltersChangedPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    batcher.push(savedViewsKeys.all, 'list');
    return true;
  }
  const { viewKey, entity, kind } = parsed.data;
  // Когда `saved_views.viewKey === null` (сервер шлёт `entity`) или у задач короткий ключ `'tasks'`,
  // инвалидируем все `workspace` только затронутой сущности — без шторма по чужим разделам.
  if (viewKey === entity || (entity === 'task' && viewKey === 'tasks')) {
    batcher.push([...savedViewsKeys.all, WORKSPACE_ENTITY_MARKER, entity], 'list');
  } else {
    batcher.push([...savedViewsKeys.all, 'workspace', viewKey, entity], 'list');
  }
  if (kind === 'filter') {
    batcher.push(savedViewsKeys.journal(entity), 'list');
    batcher.push(savedViewsKeys.catalog(entity), 'list');
  }
  return true;
}
