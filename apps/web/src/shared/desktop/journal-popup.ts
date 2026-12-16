import type { QueryClient } from '@tanstack/react-query';
import type { NotificationSnapshot } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { isUserActive } from '../attention/attention-store.js';
import { isModalLayerOpen } from '../attention/modal-layers.js';
import { chatKeys } from '../chat/chat-keys.js';
import { isOpenConversationAtBottom } from '../chat/open-conversation.js';
import { isOpenThreadAtBottom } from '../chat/open-thread.js';
import { desktopFlashTaskbar, desktopShowPopup, isDesktopShell } from './desktop-bridge.js';
import { showEditPopup } from './edit-popup.js';
import { notifyDesktopLetter, notifyDesktopLetterNotice } from './letter-popup.js';
import { popupHeading } from './popup-heading.js';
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
 * Правила тишины чата («смотрю в беседу», mute/snooze) — как у живого пути.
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
  if (snapshot.kind === 'chat.message_edited') {
    gateEditPopup(snapshot, queryClient);
    return;
  }
  if (snapshot.kind === 'urgent.message' && attempt > 0) {
    showUrgentRepeat(snapshot, queryClient);
    return;
  }
  // Уведомления задач и проектов (#1416): все рабочие и срочные (`priority !== 'low'`)
  // события поднимают всплывающий попап Tauri; клик открывает карточку сущности.
  // Исключение (#1545): `task.deleted` — карточка удалённой задачи даёт 404,
  // уведомление остаётся в журнале/Центре (клик там идёт через sourceCardOf → ридер).
  if (
    snapshot.priority !== 'low' &&
    snapshot.silent !== true &&
    snapshot.kind !== 'task.deleted' &&
    (snapshot.sourceType === 'task' || snapshot.sourceType === 'project')
  ) {
    const title = ui.notifications.kindTitles[snapshot.kind] || ui.notifications.detailTitle;
    const preview = (snapshot.preview ?? snapshot.actorName ?? '').slice(0, 500);
    void desktopShowPopup({
      id: snapshot.notificationId,
      ...(snapshot.sourceType === 'task'
        ? { taskId: snapshot.sourceId }
        : { projectId: snapshot.sourceId }),
      title: title.slice(0, 200),
      preview,
      urgent: snapshot.priority === 'urgent',
      canReply: false,
    });
    void desktopFlashTaskbar(snapshot.priority === 'urgent');
  }
}

/** Гейт попапа о правке (сам попап — `edit-popup.ts`, #1079).
 *  Трэд-гейт наблюдателей (threadNotifyAllowed) здесь НЕ применяется — это
 *  осознанно: аудитория правки решена сервером (#974: правка в обсуждении —
 *  только наблюдателям треда, правка ленты — всем членам), попап согласован
 *  с журналом/колокольчиком. Правила тишины «смотрю в беседу»/mute/snooze —
 *  применяются; правка ответа в треде (#1072) гасится только открытым окном
 *  ЭТОГО треда, как у живого пути. */
function gateEditPopup(snapshot: NotificationSnapshot, queryClient: QueryClient): void {
  const conversationId = snapshot.conversationId;
  if (!conversationId) return;
  if (
    isUserActive() &&
    !isModalLayerOpen() &&
    (snapshot.threadRootId !== null
      ? isOpenThreadAtBottom({ conversationId, threadRootId: snapshot.threadRootId })
      : isOpenConversationAtBottom(conversationId))
  ) {
    return;
  }
  const flags = conversationFlags(queryClient, conversationId);
  if (flags?.muted || flags?.snoozed) return;
  void showEditPopup(queryClient, snapshot, conversationId);
}

/** Повтор срочного: статичный попап (urgent), критичное мигание таскбара.
 * Дедуп по messageId — в стеке оболочки: висящий не дублируется. */
function showUrgentRepeat(snapshot: NotificationSnapshot, queryClient: QueryClient): void {
  const conversationId = snapshot.conversationId;
  // Полная тишина при активном просмотре низа беседы (#300/#1460, включая «Важное») —
  // как у живого пути: повтор не всплывает поверх читаемого низа ленты, но при
  // прокрутке вверх пробивается. Mute/snooze срочное пробивает (канон живого пути).
  if (
    conversationId &&
    isUserActive() &&
    !isModalLayerOpen() &&
    isOpenConversationAtBottom(conversationId)
  ) {
    return;
  }
  const id = snapshot.messageId ?? snapshot.notificationId;
  if (conversationId) {
    rememberPopupTarget(id, {
      conversationId,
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
    canReply: true,
  });
  void desktopFlashTaskbar(true);
}

/** Mute/snooze беседы из кэша списка (как в notifyDesktopMessage). */
function conversationFlags(
  queryClient: QueryClient,
  conversationId: string,
): { muted: boolean; snoozed: boolean } | null {
  const cache = queryClient.getQueryData<{
    items?: { id: string; muted: boolean; snoozed: boolean }[];
  }>(chatKeys.conversations());
  return cache?.items?.find((c) => c.id === conversationId) ?? null;
}
