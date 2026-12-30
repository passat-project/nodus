import type { QueryClient } from '@tanstack/react-query';
import type { NotificationSnapshot, PopupPriority } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { isUserActive } from '../attention/attention-store.js';
import { isModalLayerOpen } from '../attention/modal-layers.js';
import { cachedConversation } from '../chat/chat-queries.js';
import { isConversationEffectivelyMuted, isConversationSoundOnly } from '../chat/conversations.js';
import { getOpenConversation, isOpenConversationAtBottom } from '../chat/open-conversation.js';
import { isOpenThreadAtBottom, isOpenThreadMatch } from '../chat/open-thread.js';
import { presentNotification } from '../notifications/format-notification.js';
import { desktopFlashTaskbar, desktopShowPopup, isDesktopShell } from './desktop-bridge.js';
import { resolveAvatarUrl } from './desktop-notify.js';
import { showEditPopup } from './edit-popup.js';
import { notifyDesktopLetter, notifyDesktopLetterNotice } from './letter-popup.js';
import { popupHeading } from './popup-heading.js';
import {
  redactedPopupPreview,
  redactedPopupTitle,
  shouldMaskDesktopPopup,
} from './popup-privacy.js';
import { rememberPopupTarget } from './popup-targets.js';

/**
 * Попапы оболочки из ЖУРНАЛА уведомлений (#880): kinds, у которых НЕТ живого
 * попапа из `chat.message_sent` (notifyDesktopMessage). Новые сообщения
 * (chat.direct_message/mention/thread_reply/channel_post и urgent attempt=0)
 * сюда НЕ попадают — их показывает живой путь, иначе был бы двойной попап.
 * Здесь закрываются разрывы:
 *  - letter.arrived — письмо (#618, прежний notifyDesktopLetter);
 *  - chat.message_edited — правка (#189): живого пути нет, журнал молчал в
 *    оболочке → уведомление о правке не приходило даже без аватара;
 *  - urgent.message attempt>0 — повтор срочного (#100, ADR-0016 §5): каждые
 *    5 мин до часа, пока не прочитано/не ответили. Дедуп по messageId делает
 *    оболочка (стек): висящий попап не дублируется, закрытый без реакции —
 *    возвращается. Срочный попап статичен до реакции (#867, ADR-0019).
 * Правила тишины чата («смотрю в беседу», mute) — как у живого пути.
 */
export function notifyDesktopJournal(
  snapshot: NotificationSnapshot,
  attempt: number,
  queryClient: QueryClient,
): void {
  if (!isDesktopShell()) return;
  const meId = useAuthStore.getState().user?.id ?? null;
  if (meId === null || snapshot.userId !== meId) return; // чужие будила

  if (snapshot.kind === 'letter.arrived') {
    notifyDesktopLetter(snapshot);
    return;
  }
  // Шаг «Уведомить» по письму (#463): «Поступило письмо на резолюцию»,
  // «Распишите поручения», «Ознакомьтесь с письмом» — попап письма.
  if (snapshot.kind === 'step_notice' && snapshot.sourceType === 'letter') {
    notifyDesktopLetterNotice(snapshot);
    return;
  }
  if (snapshot.kind === 'chat.reaction') {
    gateReactionPopup(snapshot, queryClient);
    return;
  }
  if (
    snapshot.kind === 'chat.message_edited' ||
    (snapshot.kind === 'chat.mention' && snapshot.sourceUpdatedAt !== undefined)
  ) {
    gateEditPopup(snapshot, queryClient);
    return;
  }
  if (snapshot.kind === 'urgent.message' && attempt > 0) {
    showUrgentRepeat(snapshot, queryClient);
    return;
  }
  // Уведомления задач, проектов и прочих событий писем (#1416, #2021): все рабочие и срочные
  // (`priority !== 'low'`) события поднимают всплывающий попап Tauri; клик открывает карточку сущности.
  // Исключение (#1545): `task.deleted` — карточка удалённой задачи даёт 404,
  // уведомление остаётся в журнале/Центре (клик там идёт через sourceCardOf → ридер).
  if (
    snapshot.priority !== 'low' &&
    snapshot.silent !== true &&
    snapshot.kind !== 'task.deleted' &&
    (snapshot.sourceType === 'task' ||
      snapshot.sourceType === 'project' ||
      snapshot.sourceType === 'letter')
  ) {
    const priority: PopupPriority =
      snapshot.priority === 'urgent' ? 'urgent' : snapshot.priority === 'high' ? 'high' : 'medium';
    const urgent = snapshot.priority === 'urgent';
    const masked = shouldMaskDesktopPopup(snapshot.masked);
    const view = masked ? null : presentNotification(snapshot);
    const target =
      snapshot.sourceType === 'task'
        ? { taskId: snapshot.sourceId }
        : snapshot.sourceType === 'project'
          ? { projectId: snapshot.sourceId }
          : { letterId: snapshot.sourceId };
    void desktopShowPopup({
      id: snapshot.notificationId,
      ...target,
      title: masked ? redactedPopupTitle(urgent) : view!.title.slice(0, 200),
      preview: masked ? redactedPopupPreview('generic') : view!.reason.slice(0, 500),
      avatarUrl: masked ? undefined : resolveAvatarUrl(snapshot.actorAvatarUrl),
      urgent,
      priority,
      canReply: false,
    });
    void desktopFlashTaskbar(urgent);
  }
}

/** Гейт попапа о правке и новом `@упоминании` из правки (`edit-popup.ts`, #1079, #1624).
 *  Отсекает `priority === 'low' || silent` сразу (защита при холодном кэше
 *  замьюченной беседы), проверяет `cachedConversation` (`muted`) и
 *  правило «смотрю в низ беседы/треда» с пробросом `inActiveChat` при прокрутке вверх. */
function gateEditPopup(snapshot: NotificationSnapshot, queryClient: QueryClient): void {
  if (snapshot.priority === 'low' || snapshot.silent === true) return;
  const conversationId = snapshot.conversationId;
  if (!conversationId) return;
  const active = isUserActive();
  const modalOpen = isModalLayerOpen();
  const lookingAtBottom =
    snapshot.threadRootId !== null
      ? isOpenThreadAtBottom({ conversationId, threadRootId: snapshot.threadRootId })
      : isOpenConversationAtBottom(conversationId);
  if (active && !modalOpen && lookingAtBottom) {
    return;
  }
  const lookingAtChat =
    snapshot.threadRootId !== null
      ? isOpenThreadMatch({ conversationId, threadRootId: snapshot.threadRootId })
      : getOpenConversation() === conversationId;
  const inActiveChat = active && !modalOpen && lookingAtChat && !lookingAtBottom;
  const flags = cachedConversation(queryClient, conversationId);
  const effectivelyMuted = isConversationEffectivelyMuted(flags);
  const breaksMute = snapshot.kind === 'chat.mention';
  if (effectivelyMuted && !breaksMute) return;
  const silentSound = isConversationSoundOnly(flags);
  void showEditPopup(queryClient, snapshot, conversationId, { inActiveChat, silentSound });
}

/** Гейт попапа о реакции на сообщение (`chat.reaction`, #1845):
 *  уважает `priority === 'low'`, серверный `silent`, `muted` беседы, режим `sound_only`
 *  и приватность; клик открывает беседу/тред и прыгает к сообщению-источнику. */
function gateReactionPopup(snapshot: NotificationSnapshot, queryClient: QueryClient): void {
  if (snapshot.priority === 'low' || snapshot.silent === true) return;
  const conversationId = snapshot.conversationId;
  if (!conversationId) return;
  const active = isUserActive();
  const modalOpen = isModalLayerOpen();
  const lookingAtBottom =
    snapshot.threadRootId !== null
      ? isOpenThreadAtBottom({ conversationId, threadRootId: snapshot.threadRootId })
      : isOpenConversationAtBottom(conversationId);
  if (active && !modalOpen && lookingAtBottom) {
    return;
  }
  const lookingAtChat =
    snapshot.threadRootId !== null
      ? isOpenThreadMatch({ conversationId, threadRootId: snapshot.threadRootId })
      : getOpenConversation() === conversationId;
  const inActiveChat = active && !modalOpen && lookingAtChat && !lookingAtBottom;
  const flags = cachedConversation(queryClient, conversationId);
  if (isConversationEffectivelyMuted(flags)) return;
  const silentSound = isConversationSoundOnly(flags);

  // Вкладываем `messageId` в `id` (формат `reaction:<messageId>:<notificationId>`), чтобы клик
  // в Tauri (`popup-view.tsx` → `open-conversation`) прыгал ровно к сообщению с реакцией,
  // а разные реакции на одном сообщении не вытесняли друг друга в стеке (#1845).
  const id = snapshot.messageId
    ? `reaction:${snapshot.messageId}:${snapshot.notificationId}`
    : `reaction:${snapshot.notificationId}`;
  const masked = shouldMaskDesktopPopup(snapshot.masked);
  if (masked) {
    const payload = {
      id,
      conversationId,
      threadRootId: snapshot.threadRootId ?? undefined,
      title: redactedPopupTitle(false),
      preview: redactedPopupPreview('generic'),
      urgent: false,
      priority: 'medium' as const,
      canReply: false,
      ...(inActiveChat ? { inActiveChat: true } : {}),
    };
    void (silentSound
      ? desktopShowPopup(payload, { silentSound: true })
      : desktopShowPopup(payload));
    void desktopFlashTaskbar(false);
    return;
  }

  rememberPopupTarget(id, {
    userId: snapshot.userId,
    conversationId,
    conversationType: flags?.type ?? null,
    threadRootId: snapshot.threadRootId,
    messageId: snapshot.messageId,
    seq: snapshot.messageSeq ?? null,
  });
  const heading = popupHeading(queryClient, {
    conversationId,
    threadRootId: snapshot.threadRootId,
    authorName: snapshot.actorName,
  });
  const text = (snapshot.preview ?? '').slice(0, 200);
  const preview = heading.byline ? ui.desktop.popupByline(heading.byline, text) : text;
  const payload = {
    id,
    conversationId,
    threadRootId: snapshot.threadRootId ?? undefined,
    title:
      heading.title || snapshot.conversationTitle || ui.notifications.kindTitles['chat.reaction'],
    avatarUrl: resolveAvatarUrl(snapshot.actorAvatarUrl),
    preview,
    urgent: false,
    priority: 'medium' as const,
    canReply: false,
    ...(inActiveChat ? { inActiveChat: true } : {}),
  };
  void (silentSound ? desktopShowPopup(payload, { silentSound: true }) : desktopShowPopup(payload));
  void desktopFlashTaskbar(false);
}

/** Повтор срочного: статичный попап (urgent), критичное мигание таскбара.
 * Дедуп по messageId — в стеке оболочки: висящий не дублируется. */
function showUrgentRepeat(snapshot: NotificationSnapshot, queryClient: QueryClient): void {
  const conversationId = snapshot.conversationId;
  // Полная тишина при активном просмотре низа беседы (#300/#1460, включая «Важное») —
  // как у живого пути: повтор не всплывает поверх читаемого низа ленты, но при
  // прокрутке вверх пробивается. Mute срочное пробивает (канон живого пути).
  if (
    conversationId &&
    isUserActive() &&
    !isModalLayerOpen() &&
    isOpenConversationAtBottom(conversationId)
  ) {
    return;
  }
  const id = snapshot.messageId ?? snapshot.notificationId;
  const masked = shouldMaskDesktopPopup(snapshot.masked);
  if (masked) {
    void desktopShowPopup({
      id,
      conversationId: conversationId ?? undefined,
      threadRootId: snapshot.threadRootId ?? undefined,
      messageSeq: snapshot.messageSeq,
      title: redactedPopupTitle(true),
      preview: redactedPopupPreview('generic'),
      urgent: true,
      priority: 'urgent',
      canReply: false,
    });
    void desktopFlashTaskbar(true);
    return;
  }
  if (conversationId) {
    rememberPopupTarget(id, {
      userId: snapshot.userId,
      conversationId,
      conversationType: cachedConversation(queryClient, conversationId)?.type ?? null,
      threadRootId: snapshot.threadRootId,
      messageId: snapshot.messageId,
      seq: snapshot.messageSeq ?? null,
    });
  }
  // Откуда повтор (#1080): группа — название беседы, автор перед текстом.
  const heading = conversationId
    ? popupHeading(queryClient, {
        conversationId,
        threadRootId: snapshot.threadRootId,
        authorName: snapshot.actorName,
      })
    : null;
  const text = (snapshot.preview ?? '').slice(0, 200);
  void desktopShowPopup({
    id,
    conversationId: conversationId ?? undefined,
    threadRootId: snapshot.threadRootId ?? undefined,
    messageSeq: snapshot.messageSeq,
    title:
      heading?.title || snapshot.conversationTitle || ui.notifications.kindTitles['urgent.message'],
    preview: heading?.byline ? ui.desktop.popupByline(heading.byline, text) : text,
    urgent: true,
    priority: 'urgent',
    canReply: true,
  });
  void desktopFlashTaskbar(true);
}
