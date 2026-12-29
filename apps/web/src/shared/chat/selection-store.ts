import { ui } from '@nodus/contracts';
import { toast } from 'sonner';
import { createStore } from 'zustand/vanilla';

import { createTabScopedStore } from '../lib/tab-scoped-store.js';
import { SELECTION_LIMIT, rangeBetween, withSelection } from './selection-range.js';

/**
 * Режим мультивыбора сообщений (A6, #87, #1992): в десктопе изолирован по вкладкам
 * через `createTabScopedStore` (выделение в одной вкладке не трогает другую).
 */

interface SelectionState {
  scope: string | null;
  ids: string[];
  anchorId: string | null;
  enter: (scope: string, id: string) => void;
  toggle: (scope: string, id: string, shift?: boolean, orderedIds?: readonly string[]) => void;
  applySet: (scope: string, ids: readonly string[]) => void;
  remove: (id: string) => void;
  exit: () => void;
}

export const useSelectionStore = createTabScopedStore<SelectionState>(
  () =>
    createStore<SelectionState>((set, get) => ({
      scope: null,
      ids: [],
      anchorId: null,

      enter: (scope, id) => set({ scope, ids: [id], anchorId: id }),

      toggle: (scope, id, shift = false, orderedIds) => {
        const state = get();
        if (state.scope !== scope) {
          set({ scope, ids: [id], anchorId: id });
          return;
        }
        if (shift && state.anchorId && orderedIds) {
          const { ids, capped } = withSelection(
            state.ids,
            rangeBetween(orderedIds, state.anchorId, id),
          );
          if (capped) toast(ui.chat.selectionLimit);
          set({ ids });
          return;
        }
        if (state.ids.includes(id)) {
          const ids = state.ids.filter((x) => x !== id);
          set(ids.length === 0 ? { scope: null, ids: [], anchorId: null } : { ids });
          return;
        }
        const { ids, capped } = withSelection(state.ids, [id]);
        if (capped) {
          toast(ui.chat.selectionLimit);
          return;
        }
        set({ ids, anchorId: id });
      },

      applySet: (scope, ids) => {
        if (ids.length === 0) return;
        const state = get();
        const base = state.scope === scope ? state.ids : [];
        const merged = [...new Set([...base, ...ids])];
        const capped = merged.length > SELECTION_LIMIT;
        if (capped) toast(ui.chat.selectionLimit);
        const next = capped ? merged.slice(0, SELECTION_LIMIT) : merged;
        if (
          state.scope === scope &&
          next.length === state.ids.length &&
          next.every((id) => state.ids.includes(id))
        ) {
          return;
        }
        set({ scope, ids: next, anchorId: state.anchorId ?? next[0] ?? null });
      },

      remove: (id) =>
        set((s) => {
          if (!s.ids.includes(id)) return s;
          const ids = s.ids.filter((x) => x !== id);
          return ids.length === 0
            ? { scope: null, ids: [], anchorId: null }
            : { ids, anchorId: s.anchorId === id ? (ids[0] ?? null) : s.anchorId };
        }),

      exit: () => set({ scope: null, ids: [], anchorId: null }),
    })),
  (store) => store.getState().exit(),
);

const NO_IDS: string[] = [];

/** Выделение активно в данной ленте. */
export function useSelectionActive(scope: string): boolean {
  return useSelectionStore((s) => s.scope === scope && s.ids.length > 0);
}

/** Стабильный пустой массив — селектор не плодит ссылки. */
export function useSelectedIds(scope: string): string[] {
  return useSelectionStore((s) => (s.scope === scope ? s.ids : NO_IDS));
}
