import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { Notification, NotificationPage, NotificationSummary } from '@nodus/contracts';

import { notificationsKeys } from '../../../shared/notifications-keys.js';
import {
  applyGone,
  applyGroupGone,
  findNotificationInCache,
  flattenNotificationPages,
  rollbackGone,
} from './notifications-cache.helper.js';

function makeNotification(overrides: Partial<Notification>): Notification {
  return {
    id: 'n-1',
    seq: 1,
    priority: 'medium',
    kind: 'chat.task_message',
    sourceType: 'conversation',
    sourceId: 'c-1',
    actor: null,
    preview: 'Сообщение',
    urgentText: null,
    conversationId: 'c-1',
    conversationTitle: 'Задача 1',
    messageId: 'm-1',
    threadRootId: null,
    createdAt: '2026-12-29T10:00:00.000Z',
    readAt: null,
    ackAt: null,
    ...overrides,
  };
}

/** Unit-тесты оптимистичного обновления и отката кэша Центра уведомлений (I4, #2021). */
describe('notifications-cache.helper (#2021)', () => {
  it('applyGroupGone гасит всю не-срочную группу источника, пересчитывает сводку и откатывается rollbackGone', () => {
    const queryClient = new QueryClient();
    const n1 = makeNotification({ id: 'n-1', priority: 'medium', kind: 'chat.task_message' });
    const n2 = makeNotification({ id: 'n-2', priority: 'high', kind: 'chat.mention' });
    const nUrgent = makeNotification({ id: 'n-urg', priority: 'urgent', kind: 'urgent.message' });
    const nTask = makeNotification({
      id: 'n-task',
      priority: 'low',
      kind: 'task.observer_added',
      sourceType: 'task',
      sourceId: 't-1',
      conversationId: null,
    });

    const pageKey = notificationsKeys.list('attention');
    const infKey = notificationsKeys.infinite('attention');
    const historyKey = notificationsKeys.infinite('all');
    queryClient.setQueryData<NotificationPage>(pageKey, {
      items: [n1, n2, nUrgent],
      nextCursor: null,
      lastSeq: 3,
    });
    queryClient.setQueryData(infKey, {
      pages: [{ items: [n1, n2, nUrgent, nTask], nextCursor: null, lastSeq: 4 }],
      pageParams: [undefined],
    });
    queryClient.setQueryData(historyKey, {
      pages: [{ items: [n1, n2], nextCursor: null, lastSeq: 2 }],
      pageParams: [undefined],
    });
    queryClient.setQueryData<NotificationSummary>(notificationsKeys.summary(), {
      urgent: 1,
      high: 1,
      medium: 1,
      low: 1,
      mentions: 1,
      tasks: 1,
      taskChats: 1,
      attention: 3,
      taskbar: { urgent: 1, important: 1, normal: 1, quiet: 0 },
    });

    expect(findNotificationInCache(queryClient, 'n-2')?.id).toBe('n-2');
    expect(
      flattenNotificationPages({
        pages: [
          { items: [n1, n2], nextCursor: '1', lastSeq: 2 },
          { items: [n2, nUrgent], nextCursor: null, lastSeq: 3 },
        ],
        pageParams: [undefined, '1'],
      }).map((x) => x.id),
    ).toEqual(['n-1', 'n-2', 'n-urg']);

    const snap = applyGroupGone(queryClient, n1);

    // Срочное из той же беседы не гасится, а n1 и n2 ушли из живых страниц (история не тронута).
    expect(queryClient.getQueryData<NotificationPage>(pageKey)?.items.map((x) => x.id)).toEqual([
      'n-urg',
    ]);
    expect(
      queryClient.getQueryData<{ pages: NotificationPage[] }>(historyKey)?.pages[0]?.items,
    ).toHaveLength(2);
    expect(queryClient.getQueryData<NotificationSummary>(notificationsKeys.summary())).toEqual({
      urgent: 1,
      high: 0,
      medium: 0,
      low: 1,
      mentions: 0,
      tasks: 1,
      taskChats: 0,
      attention: 1,
      taskbar: { urgent: 1, important: 0, normal: 0, quiet: 0 },
    });

    // Откат полностью возвращает прежнее состояние страниц и сводки.
    rollbackGone(queryClient, snap);
    expect(queryClient.getQueryData<NotificationPage>(pageKey)?.items).toHaveLength(3);
    expect(
      queryClient.getQueryData<NotificationSummary>(notificationsKeys.summary())?.attention,
    ).toBe(3);

    // applyGone точечно гасит одиночную задачу и уменьшает summary.tasks и summary.low,
    // но не трогает summary.taskbar (категория tasks по умолчанию выключена на панели задач).
    const settingsBefore = { dndEnabled: false, dndStart: '22:00', dndEnd: '08:00' };
    queryClient.setQueryData(notificationsKeys.settings(), settingsBefore);
    const singleSnap = applyGone(queryClient, 'n-task');
    expect(
      queryClient.getQueryData<NotificationSummary>(notificationsKeys.summary()),
    ).toMatchObject({
      low: 0,
      tasks: 0,
      taskbar: { urgent: 1, important: 1, normal: 1, quiet: 0 },
    });
    // Параллельное изменение настроек не перетирается откатом мутации прочтения (I4).
    const settingsUpdated = { dndEnabled: true, dndStart: '23:00', dndEnd: '07:00' };
    queryClient.setQueryData(notificationsKeys.settings(), settingsUpdated);
    rollbackGone(queryClient, singleSnap);
    expect(queryClient.getQueryData(notificationsKeys.settings())).toEqual(settingsUpdated);
  });
});
