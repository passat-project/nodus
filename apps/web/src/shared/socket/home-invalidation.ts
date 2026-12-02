import { HOME_BROADCAST_EVENTS } from '@nodus/contracts';

import { homeKeys } from '../api/home-keys.js';
import type { KeyBatcher } from './invalidation-batcher.js';

const HOME_EVENTS_SET = new Set<string>(HOME_BROADCAST_EVENTS);

/**
 * События Главной (#1201): редактор сохранил или сбросил корпоративный
 * дашборд — у всех сотрудников перечитывается `homeKeys.dashboard()` без F5.
 * Если пользователь сейчас в режиме редактирования, редактор замечает рост
 * `revision` в кэше и показывает мягкое уведомление, не затирая черновик.
 */
export function pushHomeKeys(batcher: KeyBatcher, type: string): boolean {
  if (!HOME_EVENTS_SET.has(type)) return false;
  batcher.push(homeKeys.dashboard(), 'feed');
  return true;
}
