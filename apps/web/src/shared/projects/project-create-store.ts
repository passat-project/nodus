import { createStore } from 'zustand/vanilla';

import { createTabScopedStore } from '../lib/tab-scoped-store.js';

/** Заполнение окна создания проекта. */
export interface ProjectCreatePrefill {
  typeId?: string;
  portfolioId?: string;
  clientId?: string;
}

/**
 * Стор окна создания проекта (#52, #1992): в десктопе изолирован по вкладкам
 * через `createTabScopedStore`, в браузере — единый singleton.
 */
interface ProjectCreateState {
  prefill: ProjectCreatePrefill | null;
  open: (prefill?: ProjectCreatePrefill) => void;
  close: () => void;
}

export const useProjectCreateStore = createTabScopedStore<ProjectCreateState>(
  () =>
    createStore<ProjectCreateState>((set) => ({
      prefill: null,
      open: (prefill = {}) => set({ prefill }),
      close: () => set({ prefill: null }),
    })),
  (store) => store.getState().close(),
);

/** Открыть окно создания проекта в текущей активной вкладке. */
export function openProjectCreate(prefill: ProjectCreatePrefill = {}): void {
  useProjectCreateStore.getState().open(prefill);
}

/** Закрыть окно создания проекта в текущей активной вкладке. */
export function closeProjectCreate(): void {
  useProjectCreateStore.getState().close();
}
