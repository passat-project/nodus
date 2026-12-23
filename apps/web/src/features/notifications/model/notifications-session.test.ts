// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import { resetSessionState } from '../../../shared/session-reset.js';
import { useNotificationDetailStore } from './detail-store.js';
import { startNotificationsSession } from './notifications-session.js';
import { useNotificationsToastStore } from './toast-store.js';

/** AUD-005: смена пользователя в одной вкладке не оставляет личные будила. */
describe('startNotificationsSession: сброс на смену пользователя', () => {
  beforeEach(() => {
    startNotificationsSession();
  });

  it('очищает личные тосты, сводную, фильтры бесед, dnd и открытую карточку уведомления', () => {
    useNotificationsToastStore.setState({
      personal: [
        {
          key: 'conv:personal',
          snapshot: { notificationId: 'n1', preview: 'чужое сообщение' } as never,
          count: 2,
          attempt: 0,
          addedAt: Date.now(),
        },
      ],
      actions: { count: 3, latest: { notificationId: 'n2' } as never },
      mutedConversations: new Set(['conv-1']),
      snoozedConversations: new Set(['conv-2']),
      dnd: { enabled: false, start: '23:00', end: '06:00' },
    });
    useNotificationDetailStore.setState({ centerOpen: true, notificationId: 'n1' });

    resetSessionState('user-a');

    const toast = useNotificationsToastStore.getState();
    expect(toast.personal).toEqual([]);
    expect(toast.actions).toEqual({ count: 0, latest: null });
    expect(toast.mutedConversations.size).toBe(0);
    expect(toast.snoozedConversations.size).toBe(0);
    expect(toast.dnd).toEqual({ enabled: true, start: '22:00', end: '08:00' });
    expect(useNotificationDetailStore.getState().centerOpen).toBe(false);
    expect(useNotificationDetailStore.getState().notificationId).toBeNull();
  });
});
