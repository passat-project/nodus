import { createStore } from 'zustand/vanilla';

import { createTabScopedStore } from '../lib/tab-scoped-store.js';
import type { TaskCreatePrefill } from './task-create-draft.js';

/**
 * Состояние окна создания задачи (#432, #1992): в десктопе изолировано по вкладкам
 * через `createTabScopedStore`, в браузере — единый singleton.
 */
interface TaskCreateState {
  prefill: TaskCreatePrefill | null;
  open: (prefill?: TaskCreatePrefill) => void;
  close: () => void;
}

export const useTaskCreateStore = createTabScopedStore<TaskCreateState>(
  () =>
    createStore<TaskCreateState>((set) => ({
      prefill: null,
      open: (prefill = {}) => set({ prefill }),
      close: () => set({ prefill: null }),
    })),
  (store) => store.getState().close(),
);

/** Открыть окно создания задачи в текущей активной вкладке. */
export function openTaskCreate(prefill: TaskCreatePrefill = {}): void {
  useTaskCreateStore.getState().open(prefill);
}

/** Закрыть окно создания задачи в текущей активной вкладке. */
export function closeTaskCreate(): void {
  useTaskCreateStore.getState().close();
}
