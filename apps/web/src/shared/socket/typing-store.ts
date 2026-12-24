import { create } from 'zustand';

/**
 * «Печатает…» (эфемерно, #104): gateway рассылает `chat.typing` не чаще ~3 с
 * на пользователя; запись живёт до expiry (4 с > троттла) и гаснет таймером.
 * Свои события не показываем (фильтрует потребитель).
 *
 * #1838: на ключ беседы/треда хранится словарь `userId → expiresAt` — все
 * печатающие видны одновременно, таймер каждого гасит только свою запись.
 * Раунд 3: печать В ТРЕДЕ живёт под составным ключом `convId:rootId` —
 * индикатор снимается шапкой окна треда; список бесед и шапки бесед читают
 * только ключ беседы (thread-печать туда не попадает).
 */
export type TypingUsers = Record<string, number>;

interface TypingState {
  entries: Record<string, TypingUsers | undefined>;
  touch: (conversationId: string, userId: string, threadRootId?: string | null) => void;
  dropExpired: (key: string, userId: string, expiresAt: number) => void;
  reset: () => void;
}

const TYPING_TTL_MS = 4_000;

export function typingKey(conversationId: string, threadRootId?: string | null): string {
  return threadRootId ? `${conversationId}:${threadRootId}` : conversationId;
}

export const useTypingStore = create<TypingState>((set) => ({
  entries: {},
  touch(conversationId, userId, threadRootId = null) {
    const key = typingKey(conversationId, threadRootId);
    const expiresAt = Date.now() + TYPING_TTL_MS;
    set((state) => {
      const current = state.entries[key] ?? {};
      return {
        entries: { ...state.entries, [key]: { ...current, [userId]: expiresAt } },
      };
    });
    setTimeout(() => {
      useTypingStore.getState().dropExpired(key, userId, expiresAt);
    }, TYPING_TTL_MS + 50);
  },
  dropExpired(key, userId, expiresAt) {
    // Гасим только свою запись: новый touch мог перезаписать её до таймера,
    // а печатающие других пользователей продолжают жить.
    set((state) => {
      const current = state.entries[key];
      if (!current || current[userId] !== expiresAt) {
        return state;
      }
      const next = { ...current };
      delete next[userId];
      const entries = { ...state.entries };
      if (Object.keys(next).length === 0) delete entries[key];
      else entries[key] = next;
      return { entries };
    });
  },
  reset() {
    set({ entries: {} });
  },
}));
