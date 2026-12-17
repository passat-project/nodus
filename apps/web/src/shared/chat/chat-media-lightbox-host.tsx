import { useMemo, type ReactNode } from 'react';
import type { GalleryMediaItem } from '@nodus/contracts';

import { useForwardDialog } from './dialog-stores.js';
import { galleryItemsFromNotesEntries } from './gallery-api.js';
import { ImageLightbox } from './image-lightbox.js';
import { useCloseOnSectionChange } from '../lib/close-on-section-change.js';
import { useJumpStore } from './jump-store.js';
import type { NotesEntry } from './notes-flow.js';
import {
  ChatGalleryScopeContext,
  useMediaLightboxStore,
  type ChatGalleryScopeConfig,
  type MediaLightboxRequest,
} from './media-lightbox-store.js';
import { useChatGallery } from './use-chat-gallery.js';

/** Провайдер статической медиа-галереи для витрины и окон-источников «Избранного» (#1465). */
export function StaticMessagesGalleryProvider({
  entries,
  children,
}: {
  entries: readonly NotesEntry[];
  children: ReactNode;
}) {
  const value = useMemo<ChatGalleryScopeConfig>(
    () => ({ mode: 'static', items: galleryItemsFromNotesEntries(entries), canForward: true }),
    [entries],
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
  // Уход из раздела закрывает лайтбокс (#1544): просмотрщик медиа не висит
  // поверх чужих вкладок. «Перейти к сообщению» ведёт в беседу того же
  // раздела `/chat` — закрытие по смене раздела не срабатывает.
  useCloseOnSectionChange(request !== null, close);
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
    if (!item.conversationId || !item.messageId) return;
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
