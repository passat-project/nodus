import { create } from 'zustand';
import type { CurrentAbsence } from '@nodus/contracts';

import { registerSessionReset } from '../session-reset.js';

/** Статусы «кого сейчас нет», разложенные по сотрудникам. */
export interface AbsenceStatusIndex {
  /** «Сегодня» по часовому поясу компании — от него посчитаны состояния. */
  today: string;
  byUser: Record<string, CurrentAbsence>;
}

interface AbsenceStatusState {
  today: string | null;
  byUser: Record<string, CurrentAbsence>;
  /** Записать свежий ответ сервера; `null` — модуль выключен или выход. */
  apply: (index: AbsenceStatusIndex | null) => void;
}

const EMPTY: Record<string, CurrentAbsence> = {};

/**
 * Проекция статусов отсутствия для значков по всему порталу (#1097) — как
 * presence (`socket/presence-store.ts`): листовые компоненты (ячейка
 * «человек», строки выбора, список бесед) читают её селектором O(1) без
 * запроса и без провайдера. Истина — на сервере: стор заполняет единственный
 * хук `useAbsenceStatusSync` из ответа `GET /absences/current`.
 */
export const useAbsenceStatusStore = create<AbsenceStatusState>((set) => ({
  today: null,
  byUser: EMPTY,
  apply(index) {
    set(index ? { today: index.today, byUser: index.byUser } : { today: null, byUser: EMPTY });
  },
}));

// Сбрасываем кэш статусов (включая приватные причины для кадров) при смене сессии.
registerSessionReset(() => {
  useAbsenceStatusStore.getState().apply(null);
});

/** Статус сотрудника: отсутствует сегодня либо уходит в ближайшие дни. */
export function useAbsenceStatus(userId: string | null | undefined): CurrentAbsence | null {
  return useAbsenceStatusStore((state) => (userId ? (state.byUser[userId] ?? null) : null));
}

/** «Сегодня» компании из последнего ответа; до него — локальный день. */
export function useAbsenceToday(): string {
  const today = useAbsenceStatusStore((state) => state.today);
  return today ?? localDay(new Date());
}

/** Локальный календарный день браузера, `YYYY-MM-DD`. */
export function localDay(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}
