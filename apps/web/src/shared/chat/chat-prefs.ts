import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import { useAuthStore } from '../auth-store.js';
import { getCurrentUserId } from '../lib/current-user-id.js';
import { chatPrefsEnvelopeSchema, zodPersistMerge } from '../lib/persist-zod.js';
import { registerSessionReset } from '../session-reset.js';
import { isSafeCustomWallpaperUrl, type ChatWallpaperId } from './chat-wallpapers.js';

/** Выравнивание сообщений ленты (вердикт владельца 14.09.2026, модель
 *  Телеграма/Битрикс24): 'one' — все сообщения с одной стороны (свои рядом
 *  с собеседником, дефолт: широкая лента с пузырями по разным краям
 *  неудобна чтению); 'both' — классика: свои справа. Настройка пользователя
 *  (мессенджер → «Настройка» → «Оформление»), персист локальный; персональные
 *  настройки на сервере — после MVP. Живёт в shared/chat: потребитель —
 *  ChatMessageItem (shared), редактор — страница настроек мессенджера
 *  (features/chat, импорт features→shared разрешён, I6). */
export type ChatAlign = 'one' | 'both';

/** Состояние персональных настроек мессенджера (выравнивание, фон и поведение попапов). */
interface ChatPrefsState {
  align: ChatAlign;
  wallpaperId: ChatWallpaperId;
  /** Сжатый Data URL собственной загруженной картинки пользователя. */
  customPhotoUrl: string | null;
  /** Скрывать всплывающие карточки десктопа при демонстрации/записи экрана и в полноэкранном режиме (#1844). */
  suppressPopupsOnScreenBusy: boolean;
  setAlign: (align: ChatAlign) => void;
  setWallpaper: (id: ChatWallpaperId) => void;
  setCustomPhoto: (dataUrl: string) => void;
  clearCustomPhoto: () => void;
  setSuppressPopupsOnScreenBusy: (enabled: boolean) => void;
}

const STORE_NAME = 'nodus-chat-prefs-v1';
const USERLESS_KEY = 'anonymous';
type PersistedChatPrefs = Pick<
  ChatPrefsState,
  'align' | 'wallpaperId' | 'customPhotoUrl' | 'suppressPopupsOnScreenBusy'
>;
const DEFAULT_CHAT_PREFS: PersistedChatPrefs = {
  align: 'one',
  wallpaperId: 'default',
  customPhotoUrl: null,
  suppressPopupsOnScreenBusy: true,
};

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

/** Ключ настроек чата конкретного пользователя (W14-13). */
export function chatPrefsStorageKey(userId: string | null): string {
  return `${STORE_NAME}:${userId ?? USERLESS_KEY}`;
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

/** Удаляет устаревший общий ключ настроек чата без привязки к пользователю. */
export function clearLegacyChatPrefsStorage(): void {
  try {
    const storage = localStorageSafe();
    storage?.removeItem(STORE_NAME);
    storage?.removeItem(chatPrefsStorageKey(null));
  } catch {
    // Игнорируем отказ хранилища в приватном режиме.
  }
}

/** Читает сохранённые настройки чата конкретного пользователя; для анонима возвращает дефолт. */
function readScopedChatPrefs(userId: string | null): PersistedChatPrefs {
  if (!userId) return { ...DEFAULT_CHAT_PREFS };
  try {
    const raw = localStorageSafe()?.getItem(chatPrefsStorageKey(userId));
    if (!raw) return { ...DEFAULT_CHAT_PREFS };
    const parsed = JSON.parse(raw) as { state?: unknown };
    const envelope = chatPrefsEnvelopeSchema.safeParse(parsed.state);
    return envelope.success ? envelope.data : { ...DEFAULT_CHAT_PREFS };
  } catch {
    return { ...DEFAULT_CHAT_PREFS };
  }
}

const userScopedChatPrefsStorage = createJSONStorage<PersistedChatPrefs>(() => ({
  getItem: () => {
    const userId = activeUserId();
    return userId ? (localStorageSafe()?.getItem(chatPrefsStorageKey(userId)) ?? null) : null;
  },
  setItem: (_name: string, value: string) => {
    if (suppressPersist) return;
    const userId = activeUserId();
    if (!userId) return;
    localStorageSafe()?.setItem(chatPrefsStorageKey(userId), value);
  },
  removeItem: () => {
    const userId = activeUserId();
    if (!userId) return;
    localStorageSafe()?.removeItem(chatPrefsStorageKey(userId));
  },
}));

export const useChatPrefs = create<ChatPrefsState>()(
  persist(
    (set, get) => ({
      align: 'one',
      wallpaperId: 'default',
      customPhotoUrl: null,
      suppressPopupsOnScreenBusy: true,
      setAlign: (align) => set({ align }),
      setWallpaper: (wallpaperId) => set({ wallpaperId }),
      setSuppressPopupsOnScreenBusy: (suppressPopupsOnScreenBusy) =>
        set({ suppressPopupsOnScreenBusy }),
      setCustomPhoto: (customPhotoUrl) => {
        if (!isSafeCustomWallpaperUrl(customPhotoUrl)) {
          throw new Error('Недопустимый формат пользовательского фона');
        }
        // Сохраняем снимок до мутации: если `localStorage.setItem` бросит QuotaExceededError,
        // откатываем состояние в памяти, чтобы не сломать последующие setWallpaper/setAlign.
        const prev = {
          wallpaperId: get().wallpaperId,
          customPhotoUrl: get().customPhotoUrl,
        };
        try {
          set({ customPhotoUrl, wallpaperId: 'custom' });
        } catch (error) {
          try {
            set(prev);
          } catch {
            // Игнорируем вторичную ошибку записи при восстановлении, главное — не оставить
            // переполняющий customPhotoUrl в памяти стора.
          }
          throw error;
        }
      },
      clearCustomPhoto: () =>
        set((state) => ({
          customPhotoUrl: null,
          wallpaperId: state.wallpaperId === 'custom' ? 'default' : state.wallpaperId,
        })),
    }),
    {
      name: STORE_NAME,
      version: 1,
      storage: userScopedChatPrefsStorage,
      partialize: (s) => ({
        align: s.align,
        wallpaperId: s.wallpaperId,
        customPhotoUrl: s.customPhotoUrl,
        suppressPopupsOnScreenBusy: s.suppressPopupsOnScreenBusy,
      }),
      merge: zodPersistMerge<ChatPrefsState>(chatPrefsEnvelopeSchema),
    },
  ),
);

let currentUserId: string | null = activeUserId();

useAuthStore.subscribe?.((state) => {
  const nextUserId = state.user?.id ?? null;
  if (nextUserId === currentUserId) return;
  currentUserId = nextUserId;
  clearLegacyChatPrefsStorage();
  withSuppressedPersist(() => {
    useChatPrefs.setState(readScopedChatPrefs(nextUserId));
  });
});

registerSessionReset(() => {
  clearLegacyChatPrefsStorage();
  withSuppressedPersist(() => {
    useChatPrefs.setState({ ...DEFAULT_CHAT_PREFS });
  });
});
