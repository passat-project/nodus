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

  it('очищает личные тосты, сводную и открытую карточку уведомления', () => {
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
    });
    useNotificationDetailStore.setState({ centerOpen: true, notificationId: 'n1' });

    resetSessionState('user-a');

    const toast = useNotificationsToastStore.getState();
    expect(toast.personal).toEqual([]);
    expect(toast.actions).toEqual({ count: 0, latest: null });
    expect(useNotificationDetailStore.getState().centerOpen).toBe(false);
    expect(useNotificationDetailStore.getState().notificationId).toBeNull();
  });
});
