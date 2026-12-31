import { useEffect, useRef } from 'react';
import type { DesktopUnreadBadge, UnreadBuckets } from '@nodus/contracts';

import { useModuleEnabled } from '../api/module-available.js';
import { useNotificationSummary } from '../api/notifications-summary.js';
import { desktopSetUnreadBadge } from '../desktop/desktop-bridge.js';
import { useChatUnreadSummary } from './chat-queries.js';

/** Базовое имя вкладки (index.html). */
const BASE_TITLE = 'Nodus';

/**
 * Вычисляет состояние глобального бейджа из 4-уровневых счётчиков (#1425, #2081):
 * - `urgent > 0` → режим «молния» (`priority: 'urgent'`, без цифр на иконке);
 * - `important > 0` → красный счётчик (`priority: 'important'`, сумма важных);
 * - `normal > 0` → спокойный серый счётчик (`priority: 'normal'`, сумма обычных);
 * - `quiet` бейдж не зажигает (замьюченные беседы и фоновые обновления).
 */
export function computeUnreadBadge(
  bucketsList: ReadonlyArray<UnreadBuckets | undefined>,
): DesktopUnreadBadge | null {
  let urgent = 0;
  let important = 0;
  let normal = 0;
  for (const buckets of bucketsList) {
    if (!buckets) continue;
    urgent += Math.max(0, buckets.urgent);
    important += Math.max(0, buckets.important);
    normal += Math.max(0, buckets.normal);
  }
  if (urgent > 0) {
    return { count: urgent, priority: 'urgent' };
  }
  if (important > 0) {
    return { count: important, priority: 'important' };
  }
  if (normal > 0) {
    return { count: normal, priority: 'normal' };
  }
  return null;
}

/** Форматирует заголовок вкладки браузера по состоянию бейджа (#1425, #2081). */
export function formatUnreadTitle(badge: DesktopUnreadBadge | null): string {
  if (!badge) return BASE_TITLE;
  if (badge.priority === 'urgent') return `⚡ ${BASE_TITLE}`;
  return `(${badge.count}) ${BASE_TITLE}`;
}

/**
 * Заголовок вкладки и бейдж десктоп-оболочки на панели задач и в трее (#254, #1425, #2081):
 * читает настраиваемую сводку `summary.taskbar` из единого кэша `useNotificationSummary`
 * (столбец «Панель задач» матрицы категорий уведомлений — только прочитываемые события,
 * без «вечных» просрочек задач/писем с левой рейки). При выключенном модуле уведомлений
 * (I10) безопасно откатывается на счётчик Мессенджера `unread.total`.
 */
export function useUnreadTitle(): void {
  const notificationsEnabled = useModuleEnabled('notifications', 'notifications');
  const { data: notificationSummary } = useNotificationSummary();
  const { data: chatUnread } = useChatUnreadSummary();

  const lastSentKeyRef = useRef<string | null>(null);

  const sourceBuckets = notificationsEnabled ? notificationSummary?.taskbar : chatUnread?.total;
  const badge = computeUnreadBadge([sourceBuckets]);
  const badgePriority = badge?.priority ?? null;
  const badgeCount = badge?.count ?? 0;

  useEffect(() => {
    const current =
      badgePriority !== null && badgeCount > 0
        ? { priority: badgePriority, count: badgeCount }
        : null;
    document.title = formatUnreadTitle(current);
    // Дедупликация IPC-вызовов: при неизменном (priority, count) не дёргаем мост.
    const key = current ? `${current.priority}:${current.count}` : 'none';
    if (lastSentKeyRef.current !== key) {
      lastSentKeyRef.current = key;
      void desktopSetUnreadBadge(current).catch(() => undefined);
    }
  }, [badgePriority, badgeCount]);

  useEffect(
    () => () => {
      document.title = BASE_TITLE;
      lastSentKeyRef.current = null;
      void desktopSetUnreadBadge(null).catch(() => undefined);
    },
    [],
  );
}
