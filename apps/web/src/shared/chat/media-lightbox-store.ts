import { createContext, useContext } from 'react';
import { create } from 'zustand';
import type { GalleryKind, GalleryMediaItem, GalleryScope } from '@nodus/contracts';

import { registerSessionReset } from '../session-reset.js';

/**
 * Глобальный стор и React-контекст области сквозной медиа-галереи чата (#1465).
 *
 * Почему глобальный хост (как `useForwardDialog` и `useViewerStore`), а не локальный
 * `useState` в каждом пузыре:
 * 1. Переживает виртуализацию `FeedWindow` и приход новых сообщений (размонтирование
 *    пузыря не закрывает открытый просмотрщик).
 * 2. Убирает проброс 5 пропсов скоупа через всю иерархию рендера сообщений.
 * 3. Гарантирует единственный открытый просмотрщик медиа поверх портала.
 */

/** Контекст области галереи, передаваемый хостами лент, тредов, витрины и Избранного. */
export type ChatGalleryScopeConfig =
  | {
      mode: 'conversation';
      conversationId: string;
      kind?: GalleryKind;
      scope: GalleryScope;
      threadRootId?: string | null;
      /** Подсказка из хоста (уточняется ответом сервера `canForward`). */
      canForward?: boolean;
    }
  | {
      mode: 'static';
      /** Полный хронологический список кадров (например, «Избранное»). */
      items: GalleryMediaItem[];
      canForward?: boolean;
    };

/** Запрос на открытие единого медиа-просмотрщика чата. */
export interface MediaLightboxRequest {
  /** ID вложения, на котором открыть просмотрщик. */
  initialAttachmentId: string;
  /** Мгновенные локальные кадры (из сообщения/витрины) — показываются до ответа сети. */
  initialItems: GalleryMediaItem[];
  /** Контекст сквозной галереи (беседа/тред или статический список «Избранного»). */
  context: ChatGalleryScopeConfig;
  /** Колбэк навигации хоста (открытие беседы/треда при «Перейти к сообщению»). */
  onNavigate?: (conversationId: string, threadRootId: string | null) => void;
}

interface MediaLightboxState {
  request: MediaLightboxRequest | null;
  open: (request: MediaLightboxRequest) => void;
  close: () => void;
}

/** Глобальный стор открытого медиа-просмотрщика чата. */
export const useMediaLightboxStore = create<MediaLightboxState>((set) => ({
  request: null,
  open: (request) => set({ request }),
  close: () => set({ request: null }),
}));

// Закрываем медиа-просмотрщик с кадрами прошлой сессии при выходе/смене пользователя (#1915).
registerSessionReset(() => {
  useMediaLightboxStore.getState().close();
});

/** Подписчики на живое удаление сообщений по WebSocket (для открытой галереи). */
type DeletedListener = (messageId: string) => void;
const deletedListeners = new Set<DeletedListener>();

/** Уведомляет открытую галерею об удалении сообщения по WebSocket. */
export function notifyGalleryMessageDeleted(messageId: string): void {
  for (const listener of deletedListeners) listener(messageId);
}

/** Подписывает хук галереи на удаление сообщений по WebSocket. */
export function subscribeGalleryMessageDeleted(listener: DeletedListener): () => void {
  deletedListeners.add(listener);
  return () => {
    deletedListeners.delete(listener);
  };
}

/** Контекст области галереи для дерева сообщений (лента, канал, тред, избранное). */
export const ChatGalleryScopeContext = createContext<ChatGalleryScopeConfig | null>(null);

/** Возвращает область сквозной галереи текущего хоста чата (null вне чата). */
export function useChatGalleryScope(): ChatGalleryScopeConfig | null {
  return useContext(ChatGalleryScopeContext);
}
