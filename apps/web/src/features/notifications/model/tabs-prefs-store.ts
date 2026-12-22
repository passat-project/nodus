import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import { useAuthStore } from '../../../shared/auth-store.js';
import { getCurrentUserId } from '../../../shared/lib/current-user-id.js';
import {
  notificationTabsEnvelopeSchema,
  zodPersistMerge,
} from '../../../shared/lib/persist-zod.js';
import { registerSessionReset } from '../../../shared/session-reset.js';
import type { CustomFeedTab, SystemTabId } from './feed-tabs.js';

const STORE_NAME = 'nodus-notification-tabs-v1';

/** Флаг подавления записи в localStorage при программном сбросе или смене пользователя. */
let suppressPersist = false;

/** Подавляет запись в localStorage на время синхронной смены/сброса состояния стора. */
function withSuppressedPersist(fn: () => void): void {
  suppressPersist = true;
  try {
    fn();
  } finally {
    suppressPersist = false;
  }
}

/** Ключ хранения вкладок уведомлений конкретного пользователя (W14-13). */
export function notificationTabsStorageKey(userId: string): string {
  return `${STORE_NAME}:${userId}`;
}

function localStorageSafe(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function activeUserId(): string | null {
  return useAuthStore.getState?.()?.user?.id ?? getCurrentUserId();
}

/** Удаляет устаревший общий ключ вкладок уведомлений без привязки к пользователю. */
export function clearLegacyNotificationTabsStorage(): void {
  try {
    localStorageSafe()?.removeItem(STORE_NAME);
  } catch {
    // Игнорируем отказ хранилища в приватном режиме.
  }
}

/** Читает сохранённые вкладки конкретного пользователя; для анонима возвращает пустой набор. */
function readScopedNotificationTabs(
  userId: string | null,
): Pick<NotificationTabsState, 'custom' | 'hiddenSystem'> {
  if (!userId) return { custom: [], hiddenSystem: [] };
  try {
    const raw = localStorageSafe()?.getItem(notificationTabsStorageKey(userId));
    if (!raw) return { custom: [], hiddenSystem: [] };
    const parsed = JSON.parse(raw) as { state?: unknown };
    const envelope = notificationTabsEnvelopeSchema.safeParse(parsed.state);
    return envelope.success ? envelope.data : { custom: [], hiddenSystem: [] };
  } catch {
    return { custom: [], hiddenSystem: [] };
  }
}

const userScopedTabsStorage = createJSONStorage<
  Pick<NotificationTabsState, 'custom' | 'hiddenSystem'>
>(() => ({
  getItem: () => {
    const userId = activeUserId();
    return userId
      ? (localStorageSafe()?.getItem(notificationTabsStorageKey(userId)) ?? null)
      : null;
  },
  setItem: (_name: string, value: string) => {
    if (suppressPersist) return;
    const userId = activeUserId();
    if (!userId) return;
    localStorageSafe()?.setItem(notificationTabsStorageKey(userId), value);
  },
  removeItem: () => {
    const userId = activeUserId();
    if (!userId) return;
    localStorageSafe()?.removeItem(notificationTabsStorageKey(userId));
  },
}));

/**
 * Персональные вкладки-фильтры ленты уведомлений (#189): кастомные вкладки и
 * скрытые системные — ЛИЧНАЯ настройка браузера (persist `zodPersistMerge`,
 * канон persist-сторов); переезд на API-персонализацию затронет только этот
 * стор (I13). Активная вкладка — сессионное состояние ленты, не персистится.
 */
interface NotificationTabsState {
  custom: CustomFeedTab[];
  hiddenSystem: SystemTabId[];
  addTab: (
    name: string,
    kinds: CustomFeedTab['kinds'],
    priorities: CustomFeedTab['priorities'],
  ) => void;
  updateTab: (
    id: string,
    patch: { name: string; kinds: CustomFeedTab['kinds']; priorities: CustomFeedTab['priorities'] },
  ) => void;
  removeTab: (id: string) => void;
  hideSystemTab: (id: SystemTabId) => void;
  showSystemTab: (id: SystemTabId) => void;
}

export const useNotificationTabsStore = create<NotificationTabsState>()(
  persist(
    (set) => ({
      custom: [],
      hiddenSystem: [],
      addTab: (name, kinds, priorities) =>
        set((s) => ({
          custom: [...s.custom, { id: crypto.randomUUID(), name: name.trim(), kinds, priorities }],
        })),
      updateTab: (id, patch) =>
        set((s) => ({
          custom: s.custom.map((t) =>
            t.id === id
              ? { ...t, name: patch.name.trim(), kinds: patch.kinds, priorities: patch.priorities }
              : t,
          ),
        })),
      removeTab: (id) => set((s) => ({ custom: s.custom.filter((t) => t.id !== id) })),
      hideSystemTab: (id) =>
        set((s) => (s.hiddenSystem.includes(id) ? s : { hiddenSystem: [...s.hiddenSystem, id] })),
      showSystemTab: (id) => set((s) => ({ hiddenSystem: s.hiddenSystem.filter((h) => h !== id) })),
    }),
    {
      name: STORE_NAME,
      version: 1,
      storage: userScopedTabsStorage,
      partialize: (s) => ({ custom: s.custom, hiddenSystem: s.hiddenSystem }),
      merge: zodPersistMerge<NotificationTabsState>(notificationTabsEnvelopeSchema),
    },
  ),
);

let currentUserId: string | null = activeUserId();

useAuthStore.subscribe?.((state) => {
  const nextUserId = state.user?.id ?? null;
  if (nextUserId === currentUserId) return;
  currentUserId = nextUserId;
  clearLegacyNotificationTabsStorage();
  withSuppressedPersist(() => {
    useNotificationTabsStore.setState(readScopedNotificationTabs(nextUserId));
  });
});

registerSessionReset(() => {
  clearLegacyNotificationTabsStorage();
  withSuppressedPersist(() => {
    useNotificationTabsStore.setState({ custom: [], hiddenSystem: [] });
  });
});
