import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { shellEnvelopeSchema, zodPersistMerge } from '../../shared/lib/persist-zod.js';
import type { PortalBackdropId } from '../../shared/lib/portal-themes.js';
import { registerSessionReset } from '../../shared/session-reset.js';
import type { SourceRect } from './slider-panel.js';

/** Продуктовые темы «Инструмента»: светлая (ДЕФОЛТ — вердикт владельца
 * 15.09.2026, живёт в :root без атрибута) и тёмная (data-theme='dark'). */
export type ThemeId = 'dark' | 'light';

interface ShellState {
  menuCollapsed: boolean;
  theme: ThemeId;
  /** Персональный фон периметра портала (цветной тон или размытый пейзаж природы, #1566). */
  backdrop: PortalBackdropId;
  /** Верхняя карточка стека ЗАКРЫВАЕТСЯ (фаза гашения + схлопывание,
   *  requestClose → unmount, issue #63): сигнал для нижних карточек
   *  (проснуться из content-visibility-сна и отрисоваться ДО схлопывания
   *  верхней) и контура шелла (перемериться и проснуться под уходящей
   *  карточкой). Сбрасывается unmount-очисткой закрывающейся панели. */
  cardClosing: boolean;
  /** Rect источника, от которого раскрылся слайдер (shared-element); null — scale-fade. */
  lastSource: SourceRect | null;
  toggleMenu: () => void;
  toggleTheme: () => void;
  /** Явная установка темы (синхронизация с экраном подключения оболочки, #1505). */
  setTheme: (theme: ThemeId) => void;
  /** Выбор фона периметра портала (#1566). */
  setBackdrop: (backdrop: PortalBackdropId) => void;
  setCardClosing: (closing: boolean) => void;
  setLastSource: (source: SourceRect | null) => void;
}

/** Локальное UI-состояние каркаса (персонализация на сервере — позже, §10.5).
 * В localStorage (nodus-shell-v1) персистятся тема и свёрнутость левого меню
 * (#722) — настройка переживает F5 и перезапуск оболочки; остальное —
 * сессионное. Дефолт первого запуска не меняется: меню развёрнуто. */
export const useShellStore = create<ShellState>()(
  persist(
    (set) => ({
      menuCollapsed: false,
      theme: 'light',
      backdrop: 'default',
      cardClosing: false,
      lastSource: null,
      toggleMenu: () => set((s) => ({ menuCollapsed: !s.menuCollapsed })),
      toggleTheme: () => set((s) => ({ theme: s.theme === 'dark' ? 'light' : 'dark' })),
      setTheme: (theme) => set({ theme }),
      setBackdrop: (backdrop) => set({ backdrop }),
      setCardClosing: (cardClosing) => set({ cardClosing }),
      setLastSource: (lastSource) => set({ lastSource }),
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

// Эфемерные флаги анимации карточки сбрасываются при выходе/смене сессии (AUD-005, W16-23).
registerSessionReset(() => {
  useShellStore.setState({ cardClosing: false, lastSource: null });
});
