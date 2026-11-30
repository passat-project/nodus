import type { QueryClient } from '@tanstack/react-query';
import { CORRESPONDENCE_EVENTS, type RealtimeEnvelope } from '@nodus/contracts';

import { lettersKeys } from '../api/letters-keys.js';

/**
 * Живые письма (#463): карточка и журналы корреспонденции обновляются сами.
 * Payload события минимальный — только `letterId` (подробности отдаёт
 * GET /letters/:id), поэтому кэш не патчится, а перечитывается карточка
 * письма: она собрана из нескольких запросов (деталь, переходы, действия,
 * история, «ёлочка», поручения).
 *
 * Списки писем помечаются устаревшими БЕЗ перезапроса — так же, как после
 * мутаций писем (`letters-mutations.ts`, `listsStale`): открытая очередь
 * «Новые» не дёргается на каждое событие, порядок и фильтры догоняют при
 * монтировании или фокусе окна.
 *
 * `letter_deleted` (удалён как спам, Р12) — деталь письма выбрасывается из
 * кэша: карточка удалённого письма не должна остаться на экране живой.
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
  void queryClient.invalidateQueries({ queryKey: lettersKeys.lists(), refetchType: 'none' });
  return true;
}
