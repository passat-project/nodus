import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotificationSnapshot } from '@nodus/contracts';

vi.mock('../../../shared/notifications/notification-sound.js', () => ({
  playNotificationSound: vi.fn(async () => true),
}));

vi.mock('../../../shared/desktop/desktop-bridge-global.js', () => ({
  isDesktopShell: () => false,
}));

const ME = '22222222-2222-4222-8222-222222222222';
const CONV = '33333333-3333-4333-8333-333333333333';
const MSG = '44444444-4444-4444-8444-444444444444';

vi.mock('../../../shared/auth-store.js', () => ({
  useAuthStore: { getState: () => ({ user: { id: ME } }) },
}));
vi.mock('../../../shared/chat/open-conversation.js', () => ({
  getOpenConversation: () => null,
  isOpenConversationAtBottom: () => false,
}));

import { requestMessageJump, useJumpStore } from '../../../shared/chat/jump-store.js';
import { useNotificationsToastStore } from './toast-store.js';

describe('веб-тост и прыжок для chat.reaction (#1845)', () => {
  beforeEach(() => {
    useJumpStore.setState({ target: null });
    useNotificationsToastStore.setState({
      personal: [],
      actions: { count: 0, latest: null },
      mutedConversations: new Set(),
      dnd: { enabled: false, start: '22:00', end: '08:00' },
    });
  });

  it('chat.reaction (medium, messageSeq=0) идёт в personal-тост и не сносится dismissForRead', () => {
    const snap: NotificationSnapshot = {
      notificationId: 'notif-react-1',
      userId: ME,
      priority: 'medium',
      kind: 'chat.reaction',
      sourceId: CONV,
      conversationId: CONV,
      conversationTitle: 'Согласование',
      messageId: MSG,
      messageSeq: 0,
      threadRootId: null,
      preview: '👍 «Согласуйте фасад»',
      actorName: 'Борис Ночной',
      silent: false,
    };

    const store = useNotificationsToastStore.getState();
    store.push(snap, 0);
    expect(useNotificationsToastStore.getState().personal).toHaveLength(1);
    expect(useNotificationsToastStore.getState().actions.count).toBe(0);

    // Обычное прочтение ленты не должно сносить тост реакции.
    store.dismissForRead(CONV, 50);
    expect(useNotificationsToastStore.getState().personal).toHaveLength(1);

    // Гасится адресно по notificationId (из `notification.read` после `chat.reactions_read`).
    store.dismissByNotificationIds(['notif-react-1']);
    expect(useNotificationsToastStore.getState().personal).toHaveLength(0);
  });

  it('requestMessageJump извлекает UUID сообщения из reaction:<messageId>:<notificationId>', () => {
    requestMessageJump(CONV, `reaction:${MSG}:notif-react-1`);
    expect(useJumpStore.getState().target).toEqual(
      expect.objectContaining({ conversationId: CONV, messageId: MSG }),
    );
  });
});
