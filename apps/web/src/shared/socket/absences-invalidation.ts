import type { QueryClient } from '@tanstack/react-query';
import {
  ABSENCE_AUDIENCE_EVENTS,
  ABSENCE_BROADCAST_EVENTS,
  ABSENCE_EVENTS,
  type AbsenceCounters,
} from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { absencesKeys } from '../absences/absences-keys.js';
import { hasAnyUnread } from '../chat/priority-count-badge.js';
import type { KeyBatcher } from './invalidation-batcher.js';

const ABSENCE_BROADCAST_SET = new Set<string>(ABSENCE_BROADCAST_EVENTS);
const ABSENCE_AUDIENCE_SET = new Set<string>(ABSENCE_AUDIENCE_EVENTS);

/**
 * События отсутствий (#1097, #1485):
 * - broadcast `absence.created/updated/deleted`: перечитываются график, статусы
 *   «кого нет» и история; `counters` и `requests` инвалидируются ТОЛЬКО у самого
 *   сотрудника (`payload.userId === me`) или согласующего (`canApprove === true`) —
 *   исключает WS-шторм на 170 онлайн-клиентах;
 * - broadcast `absence.settings_updated`: обновляет `settings` и при наличии
 *   активных счётчиков или права согласования — `counters`;
 * - адресное `absence.counters_changed`: всегда обновляет `counters`, а `requests`
 *   — только если `payload.reason !== 'seen'` (иначе `seen` пересортирует открытый
 *   список «Мои» прямо на глазах читающего сотрудника).
 */
export function pushAbsenceKeys(
  batcher: KeyBatcher,
  type: string,
  payload: Record<string, unknown> = {},
  queryClient?: QueryClient,
): boolean {
  if (!ABSENCE_BROADCAST_SET.has(type) && !ABSENCE_AUDIENCE_SET.has(type)) return false;

  const currentUserId = useAuthStore.getState().user?.id ?? null;
  const cachedCounters = queryClient?.getQueryData<AbsenceCounters>(absencesKeys.counters());

  if (type === ABSENCE_EVENTS.COUNTERS_CHANGED) {
    batcher.push(absencesKeys.counters(), 'list');
    if (payload.reason !== 'seen') {
      batcher.push(absencesKeys.requestsRoot(), 'list');
    }
    return true;
  }

  if (type === ABSENCE_EVENTS.SETTINGS_UPDATED) {
    batcher.push(absencesKeys.settings(), 'list');
    if (cachedCounters?.canApprove === true || hasAnyUnread(cachedCounters?.mine)) {
      batcher.push(absencesKeys.counters(), 'list');
      batcher.push(absencesKeys.requestsRoot(), 'list');
    }
    return true;
  }

  batcher.push(absencesKeys.windows(), 'list');
  batcher.push(absencesKeys.current(), 'list');
  batcher.push(absencesKeys.employees(), 'list');
  batcher.push(absencesKeys.histories(), 'list');

  const targetUserId = typeof payload.userId === 'string' ? payload.userId : null;
  const affectsMyCounters =
    (targetUserId !== null && targetUserId === currentUserId) ||
    cachedCounters?.canApprove === true;
  if (affectsMyCounters) {
    batcher.push(absencesKeys.counters(), 'list');
    batcher.push(absencesKeys.requestsRoot(), 'list');
  }
  return true;
}
