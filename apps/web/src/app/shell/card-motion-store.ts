import { createStore } from 'zustand/vanilla';

import { createTabScopedStore } from '../../shared/lib/tab-scoped-store.js';
import type { SourceRect } from './slider-panel.js';

/**
 * Per-tab состояние анимации карточек стека (`cardClosing`, `lastSource`, #1992, Р3):
 * выделено из глобального `useShellStore`, чтобы закрытие карточки или rect источника
 * в одной вкладке не влияли на нижние карточки и контур другой вкладки.
 */
interface CardMotionState {
  cardClosing: boolean;
  lastSource: SourceRect | null;
  setCardClosing: (closing: boolean) => void;
  setLastSource: (source: SourceRect | null) => void;
}

export const useCardMotionStore = createTabScopedStore<CardMotionState>(
  () =>
    createStore<CardMotionState>((set) => ({
      cardClosing: false,
      lastSource: null,
      setCardClosing: (cardClosing) => set({ cardClosing }),
      setLastSource: (lastSource) => set({ lastSource }),
    })),
  (store) => store.setState({ cardClosing: false, lastSource: null }),
);
