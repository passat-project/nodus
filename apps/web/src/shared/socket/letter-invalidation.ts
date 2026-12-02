import type { QueryClient } from '@tanstack/react-query';
import { CORRESPONDENCE_EVENTS, type RealtimeEnvelope } from '@nodus/contracts';

import { lettersKeys } from '../api/letters-keys.js';

/** События писем, меняющие состав, статус, порядок или счётчик открытых журналов (#465). */
const ACTIVE_LIST_REFRESH_EVENTS = new Set<string>([
  CORRESPONDENCE_EVENTS.LETTER_RECEIVED,
  CORRESPONDENCE_EVENTS.LETTER_REGISTERED,
  CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED,
  CORRESPONDENCE_EVENTS.LETTER_SENT,
  CORRESPONDENCE_EVENTS.LETTER_CLOSED_UNREGISTERED,
  CORRESPONDENCE_EVENTS.LETTER_DELETED,
  CORRESPONDENCE_EVENTS.LETTER_HOLDERS_CHANGED,
]);

/**
 * Живые письма (#463, #465): карточка, журналы и счётчики корреспонденции
 * обновляются сами по адресным WS-событиям `correspondence.*`.
 * - Любое событие письма перечитывает `lettersKeys.counters()` (бейдж на
 *   значке «Корреспонденция» и вкладке «Новые»).
 * - Структурные события (приём, регистрация, смена стадии, отправка, закрытие,
 *   удаление, смена держателей) обновляют активные списки/журналы сразу;
 *   прочие (правка реквизитов, участники, прогресс раунда) помечают списки
 *   устаревшими без лишнего рефетча.
 * - `letter_deleted` выбрасывает карточку удалённого письма из кэша.
 *
 * true — событие наше (роутер дальше не пробует), false — не письмо.
 */
export function pushLetterKeys(queryClient: QueryClient, event: RealtimeEnvelope): boolean {
  if (!event.type.startsWith('correspondence.')) return false;
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  const letterId = typeof payload.letterId === 'string' ? payload.letterId : null;
  // События ящика (`mail_sync_failed`) письма не несут — карточку не трогают.
  if (letterId === null) return false;

  if (event.type === CORRESPONDENCE_EVENTS.LETTER_DELETED) {
    queryClient.removeQueries({ queryKey: lettersKeys.detail(letterId) });
  } else {
    for (const key of [
      lettersKeys.detail(letterId),
      lettersKeys.transitions(letterId),
      lettersKeys.actions(letterId),
      lettersKeys.history(letterId),
      lettersKeys.tree(letterId),
      lettersKeys.assignments(letterId),
    ]) {
      void queryClient.invalidateQueries({ queryKey: key });
    }
  }
  void queryClient.invalidateQueries({ queryKey: lettersKeys.counters() });
  void queryClient.invalidateQueries({
    queryKey: lettersKeys.lists(),
    refetchType: ACTIVE_LIST_REFRESH_EVENTS.has(event.type) ? 'active' : 'none',
  });
  return true;
}
