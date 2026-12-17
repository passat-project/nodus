import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { chatPrefsEnvelopeSchema, zodPersistMerge } from '../lib/persist-zod.js';
import type { ChatWallpaperId } from './chat-wallpapers.js';

/** Выравнивание сообщений ленты (вердикт владельца 14.09.2026, модель
 *  Телеграма/Битрикс24): 'one' — все сообщения с одной стороны (свои рядом
 *  с собеседником, дефолт: широкая лента с пузырями по разным краям
 *  неудобна чтению); 'both' — классика: свои справа. Настройка пользователя
 *  (мессенджер → «Настройка» → «Оформление»), персист локальный; персональные
 *  настройки на сервере — после MVP. Живёт в shared/chat: потребитель —
 *  ChatMessageItem (shared), редактор — страница настроек мессенджера
 *  (features/chat, импорт features→shared разрешён, I6). */
export type ChatAlign = 'one' | 'both';

/** Состояние персональных настроек мессенджера (выравнивание и фон чата). */
interface ChatPrefsState {
  align: ChatAlign;
  wallpaperId: ChatWallpaperId;
  /** Сжатый Data URL собственной загруженной картинки пользователя. */
  customPhotoUrl: string | null;
  setAlign: (align: ChatAlign) => void;
  setWallpaper: (id: ChatWallpaperId) => void;
  setCustomPhoto: (dataUrl: string) => void;
  clearCustomPhoto: () => void;
}

export const useChatPrefs = create<ChatPrefsState>()(
  persist(
    (set) => ({
      align: 'one',
      wallpaperId: 'default',
      customPhotoUrl: null,
      setAlign: (align) => set({ align }),
      setWallpaper: (wallpaperId) => set({ wallpaperId }),
      setCustomPhoto: (customPhotoUrl) => set({ customPhotoUrl, wallpaperId: 'custom' }),
      clearCustomPhoto: () =>
        set((state) => ({
          customPhotoUrl: null,
          wallpaperId: state.wallpaperId === 'custom' ? 'default' : state.wallpaperId,
        })),
    }),
    {
      name: 'nodus-chat-prefs-v1',
      version: 1,
      merge: zodPersistMerge<ChatPrefsState>(chatPrefsEnvelopeSchema),
    },
  ),
);
