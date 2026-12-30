import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { registerNotificationSink } from '../../../shared/socket/notification-bridge.js';
import { getOwnReadWatermark } from '../../../shared/socket/read-sync.js';
import { cachedConversation } from '../../../shared/chat/chat-queries.js';
import { desktopDismissPopups, isDesktopShell } from '../../../shared/desktop/desktop-bridge.js';
import { notifyDesktopJournal } from '../../../shared/desktop/journal-popup.js';
import { dismissPwaNotifications } from '../../../shared/lib/pwa-service-worker.js';
import { syncNotificationDeliveryPrefs } from '../../../shared/notifications/notification-delivery-prefs.js';
import {
  installNotificationSoundUnlock,
  syncNotificationSoundSettings,
} from '../../../shared/notifications/notification-sound.js';
import { useNotificationSettings } from '../api/notifications-api.js';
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
  // Синхронизация настроек уведомлений (DND, пауза фокуса, категории и звук) при старте
  // И в браузере, И в десктоп-оболочке (где `NotificationToasts` не монтируется, #2021).
  const settings = useNotificationSettings();
  useEffect(() => {
    installNotificationSoundUnlock();
  }, []);
  useEffect(() => {
    if (!settings.data) return;
    syncNotificationDeliveryPrefs(settings.data);
    syncNotificationSoundSettings({
      soundEnabled: settings.data.soundEnabled,
      soundPreset: settings.data.soundPreset,
      customSound: settings.data.customSound ?? null,
    });
  }, [settings.data]);

  useEffect(() => {
    registerNotificationSink({
      dispatched: (snapshot, attempt) => {
        // #771, #1624: read мог обогнать журнал (гонка read-before-journal) —
        // учитываем и кэш беседы, и локальный `ownReadWatermark` (в т.ч. для
        // правок по серверному `readAtMs >= sourceUpdatedAt`).
        const watermark = snapshot.conversationId
          ? getOwnReadWatermark(snapshot.conversationId)
          : undefined;
        const readUpTo = snapshot.conversationId
          ? Math.max(
              cachedConversation(queryClient, snapshot.conversationId)?.myLastReadSeq ?? 0,
              watermark?.upToSeq ?? 0,
            )
          : null;
        const updatedMs = snapshot.sourceUpdatedAt
          ? Date.parse(snapshot.sourceUpdatedAt)
          : Number.NaN;
        // Реакции (`chat.reaction`) часто ставят на старые уже прочитанные сообщения —
        // курсор чтения ленты `myLastReadSeq` не должен их отбрасывать (#1845).
        const alreadyRead =
          snapshot.kind !== 'chat.reaction' &&
          readUpTo !== null &&
          snapshot.messageSeq !== undefined &&
          snapshot.messageSeq > 0 &&
          snapshot.messageSeq <= readUpTo &&
          (snapshot.sourceUpdatedAt === undefined ||
            (!Number.isNaN(updatedMs) && (watermark?.readAtMs ?? 0) >= updatedMs));
        // #1142: серверная тишина DND — журнал/бейдж обновляем (через единый
        // socket-invalidation батчер, #1431), тост/попап нет.
        if (!snapshot.silent && !alreadyRead) {
          if (isDesktopShell()) {
            notifyDesktopJournal(snapshot, attempt, queryClient);
          } else {
            push(snapshot, attempt);
          }
        }
      },
      read: ({ sourceId, sourceType, notificationIds }) => {
        if (notificationIds) {
          useNotificationsToastStore.getState().dismissByNotificationIds(notificationIds);
          if (!isDesktopShell() && notificationIds.length > 0) {
            dismissPwaNotifications(notificationIds.map((id) => `urgent:${id}`));
          }
          return;
        }
        // Гашение всех уведомлений сущности (письма/задачи/проекты/брони/отсутствия, #1624):
        // для бесед (`sourceType === 'conversation'`) безусловное гашение
        // запрещено — частичное чтение не должно сносить более новые urgent-попапы
        // (их точечно гасит `chat.message_read` по `upToSeq`).
        if (sourceId && sourceType !== 'conversation') {
          if (isDesktopShell()) {
            void desktopDismissPopups(sourceId);
          } else {
            useNotificationsToastStore.getState().dismissBySource(sourceId);
            dismissPwaNotifications(sourceType ? [`${sourceType}:${sourceId}`] : sourceId);
          }
        }
      },
      messagesRead: ({ conversationId, upToSeq }) => {
        // #771: тост-сообщение, уже прочитанное на другом устройстве, гаснет.
        useNotificationsToastStore.getState().dismissForRead(conversationId, upToSeq);
      },
    });
    return () => registerNotificationSink(null);
  }, [push, queryClient]);
}
