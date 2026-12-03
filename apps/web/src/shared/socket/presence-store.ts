import type { PresenceStatus } from '@nodus/contracts';
import { create } from 'zustand';

/** Элемент снимка присутствия от gateway (пользователь + его актуальный статус). */
export interface PresenceSnapshotItem {
  user: { id: string };
  status: PresenceStatus;
}

/**
 * Presence (#104, #772, эфемерно): хранит реальные статусы присутствия от
 * WS-gateway (`online` / `away`; отсутствие записи в карте означает `offline`).
 * Снимок приходит подключению, обновления — всем. В БД не хранится (канон).
 */
interface PresenceState {
  /** Карта активных статусов по `userId` (`offline` в карте не хранится). */
  statuses: Record<string, 'online' | 'away' | undefined>;
  /** Полностью заменяет карту статусов данными свежего снимка от gateway. */
  applySnapshot: (entries: PresenceSnapshotItem[]) => void;
  /** Обновляет статус одного пользователя (для `offline` удаляет запись). */
  setStatus: (userId: string, status: PresenceStatus) => void;
  /** Очищает карту при разрыве/смене сессии. */
  reset: () => void;
}

export const usePresenceStore = create<PresenceState>((set) => ({
  statuses: {},
  applySnapshot(entries) {
    const statuses: Record<string, 'online' | 'away'> = {};
    for (const item of entries) {
      if (item.status === 'online' || item.status === 'away') {
        statuses[item.user.id] = item.status;
      }
    }
    set({ statuses });
  },
  setStatus(userId, status) {
    set((state) => {
      const prev = state.statuses[userId];
      if (status === 'online' || status === 'away') {
        if (prev === status) return state;
        return { statuses: { ...state.statuses, [userId]: status } };
      }
      if (prev === undefined) return state;
      const statuses = { ...state.statuses };
      delete statuses[userId];
      return { statuses };
    });
  },
  reset() {
    set({ statuses: {} });
  },
}));

/** Возвращает актуальный WS-статус присутствия пользователя (`online` | `away` | `offline`). */
export function usePresenceStatus(userId: string | null | undefined): PresenceStatus {
  return usePresenceStore((state) => (userId ? (state.statuses[userId] ?? 'offline') : 'offline'));
}
