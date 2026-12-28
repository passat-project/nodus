import { createStore } from 'zustand/vanilla';

import { createTabScopedStore } from '../lib/tab-scoped-store.js';

/**
 * Окно настроек типа (#857, #1992): в десктопе изолировано по вкладкам
 * через `createTabScopedStore`, в браузере — единый singleton.
 */
export type TypeSettingsKind = 'process-type' | 'project-type' | 'node-kind';

export interface TypeSettingsTarget {
  kind: TypeSettingsKind;
  id: string;
}

interface TypeSettingsState {
  target: TypeSettingsTarget | null;
  openSettings: (target: TypeSettingsTarget) => void;
  closeSettings: () => void;
}

export const useTypeSettingsStore = createTabScopedStore<TypeSettingsState>(
  () =>
    createStore<TypeSettingsState>((set) => ({
      target: null,
      openSettings: (target) => set({ target }),
      closeSettings: () => set({ target: null }),
    })),
  (store) => store.getState().closeSettings(),
);
