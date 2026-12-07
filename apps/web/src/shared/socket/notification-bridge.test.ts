import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  notificationMessagesRead,
  notificationRead,
  registerNotificationSink,
} from './notification-bridge.js';

/** Мост «сокет → фича уведомлений» (#100): shared не импортирует features. */
describe('notification-bridge', () => {
  afterEach(() => {
    registerNotificationSink(null);
  });

  it('notification.read пробрасывает ids для точечного гашения', () => {
    const read = vi.fn();
    registerNotificationSink({ dispatched: vi.fn(), read, messagesRead: vi.fn() });
    notificationRead('u1', 'src-1', ['n1', 'n2']);
    expect(read).toHaveBeenCalledWith({
      userId: 'u1',
      sourceId: 'src-1',
      notificationIds: ['n1', 'n2'],
    });
  });

  it('messagesRead пробрасывает watermark прочтения беседы (#771)', () => {
    const messagesRead = vi.fn();
    registerNotificationSink({ dispatched: vi.fn(), read: vi.fn(), messagesRead });
    notificationMessagesRead({ conversationId: 'c1', upToSeq: 7 });
    expect(messagesRead).toHaveBeenCalledWith({ conversationId: 'c1', upToSeq: 7 });
  });

  it('без зарегистрированного синка вызовы тихие', () => {
    registerNotificationSink(null);
    expect(() => notificationRead('u1', null, null)).not.toThrow();
    expect(() => notificationMessagesRead({ conversationId: 'c1', upToSeq: 1 })).not.toThrow();
  });
});
