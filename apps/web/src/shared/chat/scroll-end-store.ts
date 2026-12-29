import { createStore } from 'zustand/vanilla';

import { createTabScopedStore } from '../lib/tab-scoped-store.js';

/**
 * Запрос «прокрутить ленту к концу» (#1992): изолирован по вкладкам через
 * `createTabScopedStore`, чтобы отправка сообщения в одной вкладке не дёргала
 * скролл того же чата в соседней вкладке.
 */
export interface ScrollEndRequest {
  nonce: number;
  behavior: ScrollBehavior;
}

interface ScrollEndState {
  requests: Record<string, ScrollEndRequest | undefined>;
  request: (scope: string, behavior?: ScrollBehavior) => void;
}

export const useScrollEndStore = createTabScopedStore<ScrollEndState>(
  () =>
    createStore<ScrollEndState>((set) => ({
      requests: {},
      request: (scope, behavior = 'smooth') =>
        set((s) => {
          const prev = s.requests[scope];
          return {
            requests: {
              ...s.requests,
              [scope]: { nonce: (prev?.nonce ?? 0) + 1, behavior },
            },
          };
        }),
    })),
  (store) => store.setState({ requests: {} }),
);
