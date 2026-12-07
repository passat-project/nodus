import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { registerNotificationSink } from '../../../shared/socket/notification-bridge.js';
import { notificationsKeys } from '../../../shared/notifications-keys.js';
import { cachedConversation } from '../../../shared/chat/chat-queries.js';
import { isDesktopShell } from '../../../shared/desktop/desktop-bridge.js';
import { notifyDesktopJournal } from '../../../shared/desktop/journal-popup.js';
import { useNotificationsToastStore } from './toast-store.js';

/**
 * Приём живых будил журнала (#100): монтируется в AppShell (пока живой
 * сокет), регистрирует мост shared→фича: тосты по ярусу + инвалидация
 * сводки/ленты (сервер — истина). Размонтирование снимает синк тихо.
 *
 * В десктоп-оболочке внутренний тост НЕ всплывает (фидбек владельца 08.10):
 * всплывающий канал там один — попапы оболочки (ADR-0019), иначе каждое
 * сообщение звенело дважды. Новые сообщения показывает живой путь
 * (notifyDesktopMessage из chat.message_sent); журнал в оболочке закрывает
 * kinds без живого пути — письма, правки и повторы срочных (#880,
 * journal-popup.ts), без двойных попапов. Счётчики — в бейдже/колокольчике.
 */
export function useNotificationSink(): void {
  const queryClient = useQueryClient();
  const push = useNotificationsToastStore((s) => s.push);

  useEffect(() => {
    registerNotificationSink({
      dispatched: (snapshot, attempt) => {
        // #771: read мог обогнать журнал (гонка read-before-journal) — уже
        // прочитанное не всплывает; журнал/бейдж при этом обновляются.
        const readUpTo = snapshot.conversationId
          ? (cachedConversation(queryClient, snapshot.conversationId)?.myLastReadSeq ?? 0)
          : null;
        const alreadyRead =
          readUpTo !== null &&
          snapshot.sourceUpdatedAt === undefined &&
          snapshot.messageSeq !== undefined &&
          snapshot.messageSeq > 0 &&
          snapshot.messageSeq <= readUpTo;
        // #1142: серверная тишина DND — журнал/бейдж обновляем, тост/попап нет.
        if (!snapshot.silent && !alreadyRead) {
          if (isDesktopShell()) {
            notifyDesktopJournal(snapshot, attempt, queryClient);
          } else {
            push(snapshot, attempt);
          }
        }
        void queryClient.invalidateQueries({ queryKey: notificationsKeys.summary() });
        void queryClient.invalidateQueries({ queryKey: notificationsKeys.all });
      },
      read: ({ notificationIds }) => {
        if (notificationIds) {
          useNotificationsToastStore.getState().dismissByNotificationIds(notificationIds);
        }
        // #771: журнал другого устройства сходится без F5 — не только сводка.
        void queryClient.invalidateQueries({ queryKey: notificationsKeys.all });
        void queryClient.invalidateQueries({ queryKey: notificationsKeys.summary() });
      },
      messagesRead: ({ conversationId, upToSeq }) => {
        // #771: тост-сообщение, уже прочитанное на другом устройстве, гаснет.
        useNotificationsToastStore.getState().dismissForRead(conversationId, upToSeq);
      },
    });
    return () => registerNotificationSink(null);
  }, [push, queryClient]);
}
