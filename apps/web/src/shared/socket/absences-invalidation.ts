import { ABSENCE_BROADCAST_EVENTS } from '@nodus/contracts';

import { absencesKeys } from '../absences/absences-keys.js';
import type { KeyBatcher } from './invalidation-batcher.js';

const ABSENCE_EVENTS_SET = new Set<string>(ABSENCE_BROADCAST_EVENTS);

/**
 * События отсутствий (#1097): кто-то добавил, изменил или удалил отсутствие
 * — у всех перечитываются статусы «кого сейчас нет» (значки по порталу) и
 * открытые окна графика. Событие несёт только `{ absenceId, userId }`:
 * подробности приходят через API, где сервер применяет права зрителя.
 * Медленный ярус: пачка правок (больничный + сдвинутый отпуск) — один раунд.
 * true — событие обработано здесь, false — не наше (роутер пробует дальше).
 */
export function pushAbsenceKeys(batcher: KeyBatcher, type: string): boolean {
  if (!ABSENCE_EVENTS_SET.has(type)) return false;
  // Инвалидируем точечно данные отсутствий без `scope` (права не меняются от правок
  // записей), синхронно с `invalidateNow` в мутациях — гасит собственное WS-эхо.
  batcher.push(absencesKeys.windows(), 'list');
  batcher.push(absencesKeys.current(), 'list');
  batcher.push(absencesKeys.employees(), 'list');
  batcher.push(absencesKeys.histories(), 'list');
  return true;
}
