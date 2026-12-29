import { createContext, useContext } from 'react';
import { createStore } from 'zustand/vanilla';
import type { GalleryKind, GalleryMediaItem, GalleryScope } from '@nodus/contracts';

import { createTabScopedStore } from '../lib/tab-scoped-store.js';

/**
 * Стор и React-контекст области сквозной медиа-галереи чата (#1465, #1992):
 * в десктопе изолирован по вкладкам через `createTabScopedStore`, в браузере —
 * единый singleton.
 */

export type ChatGalleryScopeConfig =
  | {
      mode: 'conversation';
      conversationId: string;
      kind?: GalleryKind;
      scope: GalleryScope;
      threadRootId?: string | null;
      canForward?: boolean;
    }
  | {
      mode: 'static';
      items: GalleryMediaItem[];
      canForward?: boolean;
    };

export interface MediaLightboxRequest {
  initialAttachmentId: string;
  initialItems: GalleryMediaItem[];
  context: ChatGalleryScopeConfig;
  onNavigate?: (conversationId: string, threadRootId: string | null) => void;
}

interface MediaLightboxState {
  request: MediaLightboxRequest | null;
  open: (request: MediaLightboxRequest) => void;
  close: () => void;
}

function createMediaLightboxStore() {
  return createStore<MediaLightboxState>((set) => ({
    request: null,
    open: (request) => set({ request }),
    close: () => set({ request: null }),
  }));
}

/** Per-tab стор открытого медиа-просмотрщика чата. */
export const useMediaLightboxStore = createTabScopedStore<MediaLightboxState>(
  createMediaLightboxStore,
  (store) => store.getState().close(),
);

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
