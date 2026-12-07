import type { QueryClient } from '@tanstack/react-query';
import type { MessageLookupResult, NotificationSnapshot, UserRef } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { api } from '../api-client.js';
import { isEntityId } from '../lib/entity-id.js';
import { desktopFlashTaskbar, desktopShowPopup } from './desktop-bridge.js';
import { resolveAvatarUrl } from './desktop-notify.js';
import { popupHeading } from './popup-heading.js';
import { rememberPopupTarget } from './popup-targets.js';

/**
 * Попап о правке сообщения (#1079) — по виду как попап сообщения: аватар и
 * имя автора правки, текст «Изменено: …» (прежний вид «Сообщение
 * отредактировано» + имя в тексте выглядел системным: кто и что поменял, не
 * считывалось). В снимке журнала аватара нет — автор берётся из самого
 * сообщения (lookup беседы, только участнику; правит сообщение только его
 * автор). Lookup не ответил — попап всё равно приходит: имя из снимка,
 * инициалы вместо аватара. Правила тишины решает вызывающий
 * (`journal-popup.ts`).
 */
export async function showEditPopup(
  queryClient: QueryClient,
  snapshot: NotificationSnapshot,
  conversationId: string,
): Promise<void> {
  // Неймспейс edit: — иначе id=messageId совпал бы с живым попапом того же
  // сообщения и дедуп стека swallowed бы правку, пока оригинал висит (#880,
  // замечание валидатора): «отошёл, собеседник правит» — правка обязана прийти.
  const id = `edit:${snapshot.messageId ?? snapshot.notificationId}`;
  // Цель быстрого ответа (#1077): ответ на правку в обсуждении — в обсуждение.
  rememberPopupTarget(id, {
    conversationId,
    threadRootId: snapshot.threadRootId,
    messageId: snapshot.messageId,
    seq: snapshot.messageSeq ?? null,
  });
  const author = await editAuthor(conversationId, snapshot.messageId);
  // Откуда правка (#1080): в группе/канале/задаче — название беседы в
  // заголовке, автор — перед текстом.
  const heading = popupHeading(queryClient, {
    conversationId,
    threadRootId: snapshot.threadRootId,
    authorName: author?.displayName ?? snapshot.actorName,
  });
  const text = (snapshot.preview ?? '').slice(0, 200);
  void desktopShowPopup({
    id,
    conversationId,
    threadRootId: snapshot.threadRootId ?? undefined,
    messageSeq: snapshot.messageSeq,
    title: heading.title || ui.notifications.kindTitles['chat.message_edited'],
    avatarUrl: resolveAvatarUrl(author?.avatarUrl),
    preview: heading.byline
      ? ui.desktop.popupEditedBy(heading.byline, text)
      : ui.desktop.popupEdited(text),
    urgent: false,
    canReply: true,
  });
  void desktopFlashTaskbar(false);
}

/** Автор отредактированного сообщения; id в адрес — только строгим UUID (#908). */
async function editAuthor(
  conversationId: string,
  messageId: string | null,
): Promise<UserRef | null> {
  if (!messageId || !isEntityId(messageId)) return null;
  try {
    const { items } = await api<MessageLookupResult>(
      `/chat/conversations/${conversationId}/messages/lookup?ids=${messageId}`,
    );
    return items.find((item) => item.id === messageId)?.author ?? null;
  } catch {
    return null;
  }
}
