import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import type {
  ChatMessage,
  MessageLookupResult,
  NotificationSnapshot,
  Paginated,
  UserRef,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { api } from '../api-client.js';
import { useAuthStore } from '../auth-store.js';
import { chatKeys } from '../chat/chat-keys.js';
import { cachedConversation } from '../chat/chat-queries.js';
import { isEntityId } from '../lib/entity-id.js';
import { currentSessionEpoch } from '../lib/session-epoch.js';
import { getOwnReadWatermark } from '../socket/read-sync.js';
import { desktopFlashTaskbar, desktopShowPopup } from './desktop-bridge.js';
import { resolveAvatarUrl } from './desktop-notify.js';
import { popupHeading } from './popup-heading.js';
import {
  redactedPopupPreview,
  redactedPopupTitle,
  shouldMaskDesktopPopup,
} from './popup-privacy.js';
import { rememberPopupTarget } from './popup-targets.js';

/** Потолок случайного джиттера перед редким fallback-запросом lookup (защита от всплеска). */
const LOOKUP_JITTER_MAX_MS = 1_500;

/** Проверяет по `ownReadWatermark`, не прочитано ли событие правки на этом/другом
 *  устройстве по серверному времени (`readAtMs >= editedAtMs`, #1624). */
function isEditAlreadyRead(conversationId: string, snapshot: NotificationSnapshot): boolean {
  const watermark = getOwnReadWatermark(conversationId);
  if (!watermark) return false;
  if (snapshot.messageSeq !== undefined && watermark.upToSeq < snapshot.messageSeq) {
    return false;
  }
  const updatedMs = snapshot.sourceUpdatedAt ? Date.parse(snapshot.sourceUpdatedAt) : Number.NaN;
  return !Number.isNaN(updatedMs) && watermark.readAtMs >= updatedMs;
}

/** Ищет автора сообщения в уже загруженном кэше `queryClient` без HTTP-запросов (#1624):
 *  лента сообщений, тред, `lastMessage` и `membersPreview` беседы. */
function findCachedEditAuthor(
  queryClient: QueryClient,
  conversationId: string,
  snapshot: NotificationSnapshot,
): UserRef | null {
  const messageId = snapshot.messageId;
  if (messageId) {
    const keys: readonly (readonly unknown[])[] = snapshot.threadRootId
      ? [chatKeys.thread(conversationId, snapshot.threadRootId), chatKeys.messages(conversationId)]
      : [chatKeys.messages(conversationId)];
    for (const key of keys) {
      const data = queryClient.getQueryData<InfiniteData<Paginated<ChatMessage>>>(key);
      for (const page of data?.pages ?? []) {
        const hit = page.items.find((m) => m.id === messageId);
        if (hit) return hit.author;
      }
    }
  }
  const conv = cachedConversation(queryClient, conversationId);
  if (messageId && conv?.lastMessage?.id === messageId) {
    return conv.lastMessage.author;
  }
  if (snapshot.actorName && conv?.membersPreview?.length) {
    const byName = conv.membersPreview.find((m) => m.displayName === snapshot.actorName);
    if (byName) return byName;
  }
  return null;
}

/**
 * Попап о правке сообщения (`chat.message_edited`) и новом `@упоминании` из
 * правки (`chat.mention` с `sourceUpdatedAt`, #1079, #1624):
 * - префикс `edit:` сохраняется для обоих видов (совместим с `popup-reply.ts`);
 * - берёт автора из локального кэша `queryClient` или `snapshot.actorName` без
 *   синхронного HTTP-шторма на массовых правках; `lookup` вызывается только при
 *   отсутствии имени и кэша с джиттером;
 * - для `chat.mention` ставит `priority: 'high'` и превью без «Изменено:»,
 *   для `chat.message_edited` — `priority: 'medium'` и «Изменено: …».
 */
export async function showEditPopup(
  queryClient: QueryClient,
  snapshot: NotificationSnapshot,
  conversationId: string,
  options?: { inActiveChat?: boolean; silentSound?: boolean },
): Promise<void> {
  const meId = useAuthStore.getState().user?.id ?? null;
  if (meId === null) return;
  const sessionEpoch = currentSessionEpoch();
  if (isEditAlreadyRead(conversationId, snapshot)) return;

  // Неймспейс edit: — иначе id=messageId совпал бы с живым попапом того же
  // сообщения и дедуп стека проглотил бы правку (#880); также поддерживается
  // в fallback-разборе `popup-reply.ts`.
  const id = `edit:${snapshot.messageId ?? snapshot.notificationId}`;
  const isMention = snapshot.kind === 'chat.mention';

  const emitMasked = () => {
    const payload = {
      id,
      conversationId,
      threadRootId: snapshot.threadRootId ?? undefined,
      messageSeq: snapshot.messageSeq,
      title: redactedPopupTitle(false),
      preview: redactedPopupPreview('generic'),
      urgent: false,
      priority: (isMention ? 'high' : 'medium') as 'high' | 'medium',
      canReply: false,
      ...(options?.inActiveChat ? { inActiveChat: true } : {}),
    };
    void (options?.silentSound
      ? desktopShowPopup(payload, { silentSound: true })
      : desktopShowPopup(payload));
    void desktopFlashTaskbar(false);
  };

  if (shouldMaskDesktopPopup(snapshot.masked)) {
    emitMasked();
    return;
  }

  let author = findCachedEditAuthor(queryClient, conversationId, snapshot);
  // Сетевой lookup нужен только при полном отсутствии имени в снимке и кэше —
  // иначе при правке в общем чате на 170 человек все клиенты ударят в БД разом (#1624).
  if (!author && !snapshot.actorName) {
    author = await editAuthor(conversationId, snapshot.messageId);
    if (currentSessionEpoch() !== sessionEpoch || useAuthStore.getState().user?.id !== meId) {
      return;
    }
    // Повторная проверка после await (#1624, W15-11): за время HTTP-запроса могли прочитать или заблокировать экран.
    if (isEditAlreadyRead(conversationId, snapshot)) return;
    if (shouldMaskDesktopPopup(snapshot.masked)) {
      emitMasked();
      return;
    }
  }

  // Регистрируем цель быстрого ответа после всех отсевов (#1077, #1624, #1677, W15-10).
  rememberPopupTarget(id, {
    userId: meId,
    conversationId,
    conversationType: cachedConversation(queryClient, conversationId)?.type ?? null,
    threadRootId: snapshot.threadRootId,
    messageId: snapshot.messageId,
    seq: snapshot.messageSeq ?? null,
  });
  // Откуда событие (#1080): в группе/канале/задаче — название беседы в
  // заголовке, автор — перед текстом.
  const heading = popupHeading(queryClient, {
    conversationId,
    threadRootId: snapshot.threadRootId,
    authorName: author?.displayName ?? snapshot.actorName,
  });
  const text = (snapshot.preview ?? '').slice(0, 200);
  const preview = isMention
    ? heading.byline
      ? ui.desktop.popupByline(heading.byline, text)
      : text
    : heading.byline
      ? ui.desktop.popupEditedBy(heading.byline, text)
      : ui.desktop.popupEdited(text);
  const popupPayload = {
    id,
    conversationId,
    threadRootId: snapshot.threadRootId ?? undefined,
    messageSeq: snapshot.messageSeq,
    title:
      heading.title ||
      ui.notifications.kindTitles[isMention ? 'chat.mention' : 'chat.message_edited'],
    avatarUrl: resolveAvatarUrl(author?.avatarUrl),
    preview,
    urgent: false,
    priority: (isMention ? 'high' : 'medium') as 'high' | 'medium',
    canReply: true,
    ...(options?.inActiveChat ? { inActiveChat: true } : {}),
  };
  void (options?.silentSound
    ? desktopShowPopup(popupPayload, { silentSound: true })
    : desktopShowPopup(popupPayload));
  void desktopFlashTaskbar(false);
}

/** Редкий fallback-lookup автора, когда в кэше и в снимке нет имени; с джиттером. */
async function editAuthor(
  conversationId: string,
  messageId: string | null,
): Promise<UserRef | null> {
  if (!messageId || !isEntityId(messageId)) return null;
  if (import.meta.env.MODE !== 'test') {
    const jitterMs = Math.floor(Math.random() * LOOKUP_JITTER_MAX_MS);
    if (jitterMs > 0) await new Promise((resolve) => setTimeout(resolve, jitterMs));
  }
  try {
    const { items } = await api<MessageLookupResult>(
      `/chat/conversations/${conversationId}/messages/lookup?ids=${messageId}`,
    );
    return items.find((item) => item.id === messageId)?.author ?? null;
  } catch {
    return null;
  }
}
