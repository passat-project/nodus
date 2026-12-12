import { useMemo, type ReactNode } from 'react';
import type { ChatMessage, GalleryMediaItem } from '@nodus/contracts';

import { useForwardDialog } from './dialog-stores.js';
import { galleryItemsFromMessage } from './gallery-api.js';
import { ImageLightbox } from './image-lightbox.js';
import { useJumpStore } from './jump-store.js';
import {
  ChatGalleryScopeContext,
  useMediaLightboxStore,
  type ChatGalleryScopeConfig,
  type MediaLightboxRequest,
} from './media-lightbox-store.js';
import { useChatGallery } from './use-chat-gallery.js';

/** Провайдер статической медиа-галереи для витрины «Избранного» (#1465). */
export function StaticMessagesGalleryProvider({
  messages,
  children,
}: {
  messages: readonly ChatMessage[];
  children: ReactNode;
}) {
  const value = useMemo<ChatGalleryScopeConfig>(
    () => ({ mode: 'static', items: messages.flatMap(galleryItemsFromMessage), canForward: true }),
    [messages],
  );
  return (
    <ChatGalleryScopeContext.Provider value={value}>{children}</ChatGalleryScopeContext.Provider>
  );
}

/**
 * Глобальный хост сквозной медиа-галереи чата (#1465): монтируется один раз
 * в `ChatDialogHosts`, слушает `useMediaLightboxStore` и рендерит единый
 * просмотрщик фото+видео поверх портала.
 */
export function ChatMediaLightboxHost() {
  const request = useMediaLightboxStore((s) => s.request);
  const close = useMediaLightboxStore((s) => s.close);
  if (!request) return null;
  return <ActiveChatMediaLightbox request={request} onClose={close} />;
}

/** Внутренний слой с активной сессией сквозной галереи (монтируется только пока открыта). */
function ActiveChatMediaLightbox({
  request,
  onClose,
}: {
  request: MediaLightboxRequest;
  onClose: () => void;
}) {
  const gallery = useChatGallery(request, onClose);
  if (!gallery.current) return null;

  const handleGoToMessage = (item: GalleryMediaItem) => {
    onClose();
    useJumpStore.getState().request(item.conversationId, item.messageId, item.threadRootId);
    request.onNavigate?.(item.conversationId, item.threadRootId);
  };

  const handleForward = (item: GalleryMediaItem) => {
    onClose();
    useForwardDialog.getState().open(item.conversationId, [item.messageId]);
  };

  return (
    <ImageLightbox
      items={gallery.items}
      index={gallery.index}
      onIndex={gallery.goToIndex}
      onClose={onClose}
      canForward={gallery.canForward}
      onGoToMessage={handleGoToMessage}
      onForward={handleForward}
    />
  );
}
