import { VIEWS_BROADCAST_EVENTS } from '@nodus/contracts';

import { savedViewsKeys } from '../views/list-ext/saved-views-api.js';
import type { KeyBatcher } from './invalidation-batcher.js';

const VIEWS_EVENTS_SET = new Set<string>(VIEWS_BROADCAST_EVENTS);

/**
 * Инвалидация кэша фильтров по WS-событию `views.company_filters_changed` (#1319):
 * когда Администратор меняет общий фильтр или жмёт «Применить для всех», у всех
 * онлайн-сотрудников перечитывается `savedViewsKeys.all` (вкл. `workspace`) без F5.
 */
export function pushViewsKeys(batcher: KeyBatcher, type: string): boolean {
  if (!VIEWS_EVENTS_SET.has(type)) return false;
  batcher.push(savedViewsKeys.all, 'feed');
  return true;
}
