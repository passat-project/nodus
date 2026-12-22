import { companyFiltersChangedPayloadSchema, VIEWS_BROADCAST_EVENTS } from '@nodus/contracts';

import { savedViewsKeys } from '../views/list-ext/saved-views-api.js';
import type { KeyBatcher } from './invalidation-batcher.js';

const VIEWS_EVENTS_SET = new Set<string>(VIEWS_BROADCAST_EVENTS);

/**
 * Инвалидация кэша фильтров по WS-событию `views.company_filters_changed` (#1319):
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
  // Когда `saved_views.viewKey === null`, сервер публикует `viewKey: entity` (общий фильтр
  // всей сущности) — инвалидируем весь префикс `workspace`, иначе поверхности вроде
  // `directory.employees` или `tasks.list` не перечитаются без F5.
  if (viewKey === entity) {
    batcher.push([...savedViewsKeys.all, 'workspace'], 'list');
  } else {
    batcher.push([...savedViewsKeys.all, 'workspace', viewKey, entity], 'list');
  }
  if (kind === 'filter') {
    batcher.push(savedViewsKeys.journal(entity), 'list');
    batcher.push(savedViewsKeys.catalog(entity), 'list');
  }
  return true;
}
