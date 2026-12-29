import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { shellEnvelopeSchema, zodPersistMerge } from '../../shared/lib/persist-zod.js';
import type { PortalBackdropId } from '../../shared/lib/portal-themes.js';

/** Продуктовые темы «Инструмента»: светлая (ДЕФОЛТ) и тёмная (`data-theme='dark'`). */
export type ThemeId = 'dark' | 'light';

interface ShellState {
  menuCollapsed: boolean;
  theme: ThemeId;
  /** Персональный фон периметра портала (цветной тон или размытый пейзаж природы, #1566). */
  backdrop: PortalBackdropId;
  toggleMenu: () => void;
  toggleTheme: () => void;
  /** Явная установка темы (синхронизация с экраном подключения оболочки, #1505). */
  setTheme: (theme: ThemeId) => void;
  /** Выбор фона периметра портала (#1566). */
  setBackdrop: (backdrop: PortalBackdropId) => void;
}

/** Глобальное UI-состояние каркаса (тема, фон, свёрнутость левого меню);
 *  per-tab состояние анимации карточек (`cardClosing`/`lastSource`) выделено
 *  в `card-motion-store.ts` (#1992, Р3). */
export const useShellStore = create<ShellState>()(
  persist(
    (set) => ({
      menuCollapsed: false,
      theme: 'light',
      backdrop: 'default',
      toggleMenu: () => set((s) => ({ menuCollapsed: !s.menuCollapsed })),
      toggleTheme: () => set((s) => ({ theme: s.theme === 'dark' ? 'light' : 'dark' })),
      setTheme: (theme) => set({ theme }),
      setBackdrop: (backdrop) => set({ backdrop }),
    }),
    {
      name: 'nodus-shell-v1',
      version: 1,
      partialize: (state) => ({
        theme: state.theme,
        backdrop: state.backdrop,
        menuCollapsed: state.menuCollapsed,
      }),
      merge: zodPersistMerge<ShellState>(shellEnvelopeSchema),
    },
  ),
);
