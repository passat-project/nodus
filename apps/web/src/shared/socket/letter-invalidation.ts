import type { QueryClient } from '@tanstack/react-query';
import { CORRESPONDENCE_EVENTS, Permission, type RealtimeEnvelope } from '@nodus/contracts';

import { lettersKeys } from '../api/letters-keys.js';
import { useAuthStore } from '../auth-store.js';
import { counterpartiesKeys } from '../counterparties/keys.js';
import type { KeyBatcher } from './invalidation-batcher.js';

/** События писем, меняющие состав, статус, порядок, счётчики или колонки открытых журналов (#465, #1454). */
const ACTIVE_LIST_REFRESH_EVENTS = new Set<string>([
  CORRESPONDENCE_EVENTS.LETTER_RECEIVED,
  CORRESPONDENCE_EVENTS.LETTER_REGISTERED,
  CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED,
  CORRESPONDENCE_EVENTS.LETTER_UPDATED,
  CORRESPONDENCE_EVENTS.LETTER_ACTION_PRESSED,
  CORRESPONDENCE_EVENTS.LETTER_ATTACHMENT_UPLOADED,
  CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
  CORRESPONDENCE_EVENTS.LETTER_RELATIONS_CHANGED,
  CORRESPONDENCE_EVENTS.LETTER_PRESS_STARTED,
  CORRESPONDENCE_EVENTS.LETTER_PRESS_UPDATED,
  CORRESPONDENCE_EVENTS.LETTER_PRESS_SUBMITTED,
  CORRESPONDENCE_EVENTS.LETTER_PRESS_RETURNED,
  CORRESPONDENCE_EVENTS.LETTER_PRESS_COMPLETION_BLOCKED,
  CORRESPONDENCE_EVENTS.LETTER_ASSIGNMENTS_UPDATED,
  CORRESPONDENCE_EVENTS.LETTER_SENT,
  CORRESPONDENCE_EVENTS.LETTER_CLOSED_UNREGISTERED,
  CORRESPONDENCE_EVENTS.LETTER_DELETED,
  CORRESPONDENCE_EVENTS.LETTER_HOLDERS_CHANGED,
]);

/** События писем, меняющие счётчики или видимость писем в карточках/списках контрагентов. */
const COUNTERPARTY_REFRESH_EVENTS = new Set<string>([
  CORRESPONDENCE_EVENTS.LETTER_REGISTERED,
  CORRESPONDENCE_EVENTS.LETTER_UPDATED,
  CORRESPONDENCE_EVENTS.LETTER_DELETED,
  CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
  CORRESPONDENCE_EVENTS.LETTER_CLOSED_UNREGISTERED,
]);

/** События, которые меняют бейдж «Новые» у регистраторов канцелярии при broadcast. */
const REGISTRAR_COUNTER_EVENTS = new Set<string>([
  CORRESPONDENCE_EVENTS.LETTER_RECEIVED,
  CORRESPONDENCE_EVENTS.LETTER_REGISTERED,
  CORRESPONDENCE_EVENTS.LETTER_CLOSED_UNREGISTERED,
  CORRESPONDENCE_EVENTS.LETTER_DELETED,
]);

/** Проверяет, загружена ли карточка указанного письма в локальном кэше (PERF-13). */
function hasLetterInCache(queryClient: QueryClient, letterId: string): boolean {
  const cache = (queryClient as { getQueryCache?: QueryClient['getQueryCache'] }).getQueryCache?.();
  if (!cache || typeof cache.find !== 'function') return true;
  return Boolean(cache.find({ queryKey: lettersKeys.detail(letterId) }));
}

/**
 * Живые письма (#463, #465, аудит PERF-13):
 * - Карточные ключи и списки проходят через `KeyBatcher` (коалесцинг 150/600 мс),
 *   а карточные ключи не инвалидируются, если сама карточка не открыта в кэше.
 * - При broadcast-событиях обычных писем (`payload.broadcast === true`) счётчик
 *   `lettersKeys.counters()` перечитывается только у регистраторов канцелярии,
 *   а для остальных 167 сотрудников просто помечается устаревшим (`refetchType: 'none'`),
 *   что устраняет шторм 170–510 одновременных запросов на каждое письмо.
 * - Адресные события (в т.ч. `LETTER_HOLDERS_CHANGED`, `LETTER_RECEIVED`) всегда
 *   обновляют счётчики и активные списки через батчер.
 *
 * true — событие наше (роутер дальше не пробует), false — не письмо.
 */
export function pushLetterKeys(
  batcher: KeyBatcher,
  queryClient: QueryClient,
  event: RealtimeEnvelope,
): boolean {
  if (!event.type.startsWith('correspondence.')) return false;
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  const letterId = typeof payload.letterId === 'string' ? payload.letterId : null;
  // События ящика (`mail_sync_failed`) письма не несут — карточку не трогают.
  if (letterId === null) return false;

  if (event.type === CORRESPONDENCE_EVENTS.LETTER_DELETED) {
    queryClient.removeQueries({ queryKey: lettersKeys.detail(letterId) });
  } else if (hasLetterInCache(queryClient, letterId)) {
    for (const key of [
      lettersKeys.detail(letterId),
      lettersKeys.transitions(letterId),
      lettersKeys.actions(letterId),
      lettersKeys.history(letterId),
      lettersKeys.tree(letterId),
      lettersKeys.assignments(letterId),
    ]) {
      batcher.push(key, 'feed');
    }
  }

  const isBroadcast = payload.broadcast === true;
  const isRegistrar =
    useAuthStore.getState().user?.permissions.includes(Permission.CORRESPONDENCE_REGISTER) ?? false;
  const shouldRefetchCounters =
    !isBroadcast || (isRegistrar && REGISTRAR_COUNTER_EVENTS.has(event.type));
  if (shouldRefetchCounters) {
    batcher.push(lettersKeys.counters(), 'list');
  } else {
    void queryClient.invalidateQueries({
      queryKey: lettersKeys.counters(),
      refetchType: 'none',
    });
  }

  if (ACTIVE_LIST_REFRESH_EVENTS.has(event.type)) {
    batcher.push(lettersKeys.lists(), 'list');
  } else {
    void queryClient.invalidateQueries({
      queryKey: lettersKeys.lists(),
      refetchType: 'none',
    });
  }

  // Обновляем счётчики писем у контрагентов только при событиях, меняющих состав/участников писем.
  if (COUNTERPARTY_REFRESH_EVENTS.has(event.type)) {
    batcher.push(counterpartiesKeys.all, 'list');
  }
  return true;
}
