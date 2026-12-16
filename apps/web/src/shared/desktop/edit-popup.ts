import type { QueryClient } from '@tanstack/react-query';
import type { MessageLookupResult, NotificationSnapshot, UserRef } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { api } from '../api-client.js';
import { isEntityId } from '../lib/entity-id.js';
import { getOwnReadWatermark } from '../socket/read-sync.js';
import { desktopFlashTaskbar, desktopShowPopup } from './desktop-bridge.js';
import { resolveAvatarUrl } from './desktop-notify.js';
import { popupHeading } from './popup-heading.js';
import { rememberPopupTarget } from './popup-targets.js';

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

/**
 * Попап о правке сообщения (`chat.message_edited`) и новом `@упоминании` из
 * правки (`chat.mention` с `sourceUpdatedAt`, #1079, #1624):
 * - префикс `edit:` сохраняется для обоих видов (совместим с `popup-reply.ts`);
 * - проверяет `ownReadWatermark` до и после `await editAuthor`;
 * - для `chat.mention` ставит `priority: 'high'` и превью без «Изменено:»,
 *   для `chat.message_edited` — `priority: 'medium'` и «Изменено: …».
 */
export async function showEditPopup(
  queryClient: QueryClient,
  snapshot: NotificationSnapshot,
  conversationId: string,
): Promise<void> {
  if (isEditAlreadyRead(conversationId, snapshot)) return;

  const author = await editAuthor(conversationId, snapshot.messageId);
  // Повторная проверка после await (#1624): за время HTTP-запроса могли прочитать.
  if (isEditAlreadyRead(conversationId, snapshot)) return;

  // Неймспейс edit: — иначе id=messageId совпал бы с живым попапом того же
  // сообщения и дедуп стека проглотил бы правку (#880); также поддерживается
  // в fallback-разборе `popup-reply.ts`.
  const id = `edit:${snapshot.messageId ?? snapshot.notificationId}`;
  // Регистрируем цель быстрого ответа после всех отсевов (#1077, #1624).
  rememberPopupTarget(id, {
    conversationId,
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
  const isMention = snapshot.kind === 'chat.mention';
  const preview = isMention
    ? heading.byline
      ? ui.desktop.popupByline(heading.byline, text)
      : text
    : heading.byline
      ? ui.desktop.popupEditedBy(heading.byline, text)
      : ui.desktop.popupEdited(text);
  void desktopShowPopup({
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
    priority: isMention ? 'high' : 'medium',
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
