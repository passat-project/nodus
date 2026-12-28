import { createStore } from 'zustand/vanilla';

import { createTabScopedStore } from '../lib/tab-scoped-store.js';

/**
 * Запрос «открыть беседу в хосте мессенджера» (#306, #1992): изолирован по вкладкам
 * через `createTabScopedStore`.
 */
export interface ConversationOpenRequest {
  conversationId: string;
  /** null — основная лента; uuid — окно треда канала. */
  threadRootId: string | null;
  nonce: number;
}

interface ConversationOpenState {
  request: ConversationOpenRequest | null;
  open: (conversationId: string, threadRootId: string | null) => void;
  consume: (nonce: number) => void;
}

let nonceSeq = 0;

export const useConversationOpenStore = createTabScopedStore<ConversationOpenState>(
  () =>
    createStore<ConversationOpenState>((set) => ({
      request: null,
      open: (conversationId, threadRootId) =>
        set({ request: { conversationId, threadRootId, nonce: ++nonceSeq } }),
      consume: (nonce) => set((s) => (s.request?.nonce === nonce ? { request: null } : s)),
    })),
  (store) => store.setState({ request: null }),
);
