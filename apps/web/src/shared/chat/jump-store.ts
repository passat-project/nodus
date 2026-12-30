import { createStore } from 'zustand/vanilla';

import { createTabScopedStore } from '../lib/tab-scoped-store.js';

/**
 * Прыжок к сообщению + вспышка (A2/A3/A7, #87, #1992): в десктопе изолированы по
 * вкладкам через `createTabScopedStore`, чтобы прыжок в одной вкладке чата не
 * сдвигал ленту того же чата в другой вкладке.
 */

export interface JumpTarget {
  conversationId: string;
  /** null — основная лента; uuid — окно треда канала. */
  threadRootId: string | null;
  messageId: string;
  nonce: number;
  requestedAt: number;
}

/** Протухший запрос (беседа так и не открылась) — игнорируется. 20 с (#307). */
export const JUMP_TTL_MS = 20_000;

let nonceSeq = 0;

interface JumpState {
  target: JumpTarget | null;
  request: (conversationId: string, messageId: string, threadRootId?: string | null) => void;
  consume: (nonce: number) => void;
}

export const useJumpStore = createTabScopedStore<JumpState>(
  () =>
    createStore<JumpState>((set) => ({
      target: null,
      request: (conversationId, messageId, threadRootId = null) =>
        set({
          target: {
            conversationId,
            messageId,
            threadRootId,
            nonce: ++nonceSeq,
            requestedAt: Date.now(),
          },
        }),
      consume: (nonce) => set((s) => (s.target?.nonce === nonce ? { target: null } : s)),
    })),
  (store) => store.setState({ target: null }),
);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Извлекает валидный UUID сообщения (снимая префиксы `edit:` и `reaction:<uuid>[:<notifId>]`, #1845). */
function normalizeJumpMessageId(rawMessageId: string | null | undefined): string | null {
  if (!rawMessageId) return null;
  let id = rawMessageId;
  if (id.startsWith('edit:')) {
    id = id.slice('edit:'.length);
  } else if (id.startsWith('reaction:')) {
    const rest = id.slice('reaction:'.length);
    const sep = rest.indexOf(':');
    id = sep === -1 ? rest : rest.slice(0, sep);
  }
  return UUID_RE.test(id) ? id : null;
}

/** Прыжок к сообщению-причине уведомления в текущей активной вкладке (#1072). */
export function requestMessageJump(
  conversationId: string,
  rawMessageId: string | null | undefined,
  threadRootId?: string | null,
): void {
  const id = normalizeJumpMessageId(rawMessageId);
  if (!id) return;
  useJumpStore.getState().request(conversationId, id, threadRootId ?? null);
}

/** Адресный прыжок к сообщению в КОНКРЕТНОЙ вкладке `tabId` (пуш В2 #1992). */
export function requestMessageJumpForTab(
  tabId: string,
  conversationId: string,
  rawMessageId: string | null | undefined,
  threadRootId?: string | null,
): void {
  const id = normalizeJumpMessageId(rawMessageId);
  if (!id) return;
  useJumpStore
    .forTab(tabId)
    .getState()
    .request(conversationId, id, threadRootId ?? null);
}

/** Длительность вспышки — ~2 с (.animate-message-flash). */
export const FLASH_MS = 2000;

interface FlashState {
  messageId: string | null;
  flash: (messageId: string) => void;
  clear: () => void;
}

export const useFlashStore = createTabScopedStore<FlashState>(
  () => {
    let flashTimer: number | undefined;
    return createStore<FlashState>((set) => ({
      messageId: null,
      flash: (messageId) => {
        window.clearTimeout(flashTimer);
        set({ messageId });
        flashTimer = window.setTimeout(() => set({ messageId: null }), FLASH_MS);
      },
      clear: () => {
        window.clearTimeout(flashTimer);
        set({ messageId: null });
      },
    }));
  },
  (store) => store.getState().clear(),
);
