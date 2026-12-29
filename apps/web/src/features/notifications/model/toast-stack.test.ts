import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotificationSnapshot } from '@nodus/contracts';

const playNotificationSoundMock = vi.fn(async () => true);
const isDesktopShellMock = vi.fn(() => false);

vi.mock('../../../shared/notifications/notification-sound.js', () => ({
  playNotificationSound: (...args: unknown[]) => playNotificationSoundMock(...(args as [])),
}));

vi.mock('../../../shared/desktop/desktop-bridge-global.js', () => ({
  isDesktopShell: () => isDesktopShellMock(),
}));

import { useNotificationsToastStore } from './toast-store.js';

/** B7/F2/F3 на самом сторе: «+1» при повторе того же чата ≤60 с, кап 3
 *  (предел десктопных попапов, #1038), сводная действий растёт одним
 *  контейнером. */
const ME = '22222222-2222-2222-2222-222222222222';
const CONV = '33333333-3333-3333-3333-333333333333';

function snap(n: number, overrides: Partial<NotificationSnapshot> = {}): NotificationSnapshot {
  return {
    notificationId: `n${n}`,
    userId: ME,
    priority: 'high',
    kind: 'chat.direct_message',
    sourceId: CONV,
    conversationId: CONV,
    conversationTitle: 'Беседа',
    messageId: `m${n}`,
    threadRootId: null,
    preview: `текст ${n}`,
    actorName: 'Автор',
    ...overrides,
  };
}

vi.mock('../../../shared/auth-store.js', () => ({
  useAuthStore: { getState: () => ({ user: { id: ME } }) },
}));
vi.mock('../../../shared/chat/open-conversation.js', () => ({
  getOpenConversation: () => null,
  isOpenConversationAtBottom: () => false,
}));

describe('toast-store push', () => {
  beforeEach(() => {
    useNotificationsToastStore.setState({
      personal: [],
      actions: { count: 0, latest: null },
      mutedConversations: new Set(),
      snoozedConversations: new Set(),
      dnd: { enabled: false, start: '22:00', end: '08:00' },
    });
  });

  it('B7: второе личное того же чата ≤60 с — «+1», не новый тост', () => {
    const s = useNotificationsToastStore.getState();
    s.push(snap(1), 0);
    s.push(snap(2), 0);
    const personal = useNotificationsToastStore.getState().personal;
    expect(personal).toHaveLength(1);
    expect(personal[0]!.count).toBe(2);
  });

  it('F2: кап 3 видимых — старейшее вытесняется', () => {
    const s = useNotificationsToastStore.getState();
    for (let i = 0; i < 6; i += 1) {
      s.push(snap(i, { conversationId: `c${i}`, sourceId: `c${i}` }), 0);
    }
    const personal = useNotificationsToastStore.getState().personal;
    expect(personal).toHaveLength(3);
    expect(personal[0]!.snapshot.conversationId).toBe('c3');
  });

  it('F3: средний приоритет — сводная карточка одним счётчиком', () => {
    const s = useNotificationsToastStore.getState();
    s.push(snap(1, { priority: 'medium', kind: 'action.assignment' }), 0);
    s.push(snap(2, { priority: 'medium', kind: 'action.approval' }), 0);
    const { personal, actions } = useNotificationsToastStore.getState();
    expect(personal).toHaveLength(0);
    expect(actions.count).toBe(2);
  });

  it('срочные не стекаются попарно — каждая отдельно', () => {
    const s = useNotificationsToastStore.getState();
    s.push(snap(1, { priority: 'urgent', kind: 'urgent.message' }), 0);
    s.push(snap(2, { priority: 'urgent', kind: 'urgent.message' }), 0);
    expect(useNotificationsToastStore.getState().personal).toHaveLength(2);
  });

  it('#1032: две смены срока за 60 с — «+1» с СВЕЖИМ сроком, не старым', () => {
    const s = useNotificationsToastStore.getState();
    const deadline = (n: number, preview: string) =>
      snap(n, {
        kind: 'task.deadline_changed',
        conversationId: null,
        sourceId: 'task-1',
        messageId: null,
        preview,
      });
    s.push(deadline(1, 'Срок: 26.11.2026'), 0);
    s.push(deadline(2, 'Срок: 28.11.2026'), 0);
    const personal = useNotificationsToastStore.getState().personal;
    expect(personal).toHaveLength(1);
    expect(personal[0]!.count).toBe(2);
    expect(personal[0]!.snapshot.preview).toBe('Срок: 28.11.2026');
  });

  it('#1032: новые сообщения чата сохраняют превью первого (B7 не сломан)', () => {
    const s = useNotificationsToastStore.getState();
    s.push(snap(1, { preview: 'первое' }), 0);
    s.push(snap(2, { preview: 'второе' }), 0);
    const personal = useNotificationsToastStore.getState().personal;
    expect(personal[0]!.count).toBe(2);
    expect(personal[0]!.snapshot.preview).toBe('первое');
  });
});

describe('toast-store syncWithAttention (#616)', () => {
  beforeEach(() => {
    useNotificationsToastStore.setState({
      personal: [],
      actions: { count: 0, latest: null },
      mutedConversations: new Set(),
      snoozedConversations: new Set(),
      dnd: { enabled: false, start: '22:00', end: '08:00' },
    });
  });

  it('внимание угасло — сводная карточка гаснет (не висит бесконечно)', () => {
    const s = useNotificationsToastStore.getState();
    s.push(snap(1, { priority: 'medium', kind: 'letter.arrived', conversationId: null }), 0);
    expect(useNotificationsToastStore.getState().actions.count).toBe(1);
    // Письмо открыли: журнал больше не требует внимания.
    s.syncWithAttention(0);
    expect(useNotificationsToastStore.getState().actions.count).toBe(0);
  });

  it('внимание осталось — карточка живёт', () => {
    const s = useNotificationsToastStore.getState();
    s.push(snap(1, { priority: 'medium', kind: 'letter.arrived', conversationId: null }), 0);
    s.syncWithAttention(1);
    expect(useNotificationsToastStore.getState().actions.count).toBe(1);
  });

  it('пустая сводка — no-op (лишних ре-рендеров нет)', () => {
    const s = useNotificationsToastStore.getState();
    const before = useNotificationsToastStore.getState().actions;
    s.syncWithAttention(0);
    expect(useNotificationsToastStore.getState().actions).toBe(before);
  });
});

describe('toast-store dismiss: прочтение на другом устройстве (#771)', () => {
  const CONV2 = '44444444-4444-4444-4444-444444444444';

  beforeEach(() => {
    const now = Date.now();
    useNotificationsToastStore.setState({
      personal: [
        { key: 'a', snapshot: snap(1, { messageSeq: 3 }), count: 1, attempt: 0, addedAt: now },
        { key: 'b', snapshot: snap(2, { messageSeq: 9 }), count: 1, attempt: 0, addedAt: now },
        {
          key: 'c',
          snapshot: snap(3, { conversationId: CONV2, sourceId: CONV2, messageSeq: 1 }),
          count: 1,
          attempt: 0,
          addedAt: now,
        },
        {
          key: 'd',
          snapshot: snap(4, { messageSeq: undefined }),
          count: 1,
          attempt: 0,
          addedAt: now,
        },
      ],
      actions: { count: 0, latest: null },
      mutedConversations: new Set(),
      snoozedConversations: new Set(),
      dnd: { enabled: false, start: '22:00', end: '08:00' },
    });
  });

  it('гасит сообщения до watermark, более новое и чужие беседы остаются', () => {
    useNotificationsToastStore.getState().dismissForRead(CONV, 5);
    expect(useNotificationsToastStore.getState().personal.map((t) => t.key)).toEqual([
      'b',
      'c',
      'd',
    ]);
  });

  it('без messageSeq не гадаем — тост живёт до TTL', () => {
    const now = Date.now();
    useNotificationsToastStore.setState({
      personal: [
        {
          key: 'd',
          snapshot: snap(4, { messageSeq: undefined }),
          count: 1,
          attempt: 0,
          addedAt: now,
        },
      ],
    });
    useNotificationsToastStore.getState().dismissForRead(CONV, 100);
    expect(useNotificationsToastStore.getState().personal.map((t) => t.key)).toEqual(['d']);
  });

  it('точечное прочтение уведомления гасит по notificationId', () => {
    useNotificationsToastStore.getState().dismissByNotificationIds(['n2']);
    expect(useNotificationsToastStore.getState().personal.map((t) => t.key)).toEqual([
      'a',
      'c',
      'd',
    ]);
  });

  it('схлопнутый тост (+1) хранит maxMessageSeq из push и не гасится при прочтении только первого сообщения', () => {
    useNotificationsToastStore.setState({ personal: [] });
    const store = useNotificationsToastStore.getState();
    store.push(snap(1, { messageSeq: 3 }), 0);
    store.push(snap(2, { messageSeq: 7 }), 0);

    const [stacked] = useNotificationsToastStore.getState().personal;
    expect(stacked?.count).toBe(2);
    expect(stacked?.snapshot.messageSeq).toBe(3);
    expect(stacked?.maxMessageSeq).toBe(7);

    store.dismissForRead(CONV, 5);
    expect(useNotificationsToastStore.getState().personal).toHaveLength(1);

    store.dismissForRead(CONV, 7);
    expect(useNotificationsToastStore.getState().personal).toEqual([]);
  });

  it('при переполнении PERSONAL_TOAST_CAP срочные тосты не вытесняются обычным high (#1624)', () => {
    useNotificationsToastStore.setState({ personal: [] });
    const store = useNotificationsToastStore.getState();
    store.push(
      snap(1, { priority: 'urgent', messageId: 'm1', sourceId: 'c1', conversationId: 'c1' }),
      0,
    );
    store.push(
      snap(2, { priority: 'urgent', messageId: 'm2', sourceId: 'c2', conversationId: 'c2' }),
      0,
    );
    store.push(
      snap(3, { priority: 'urgent', messageId: 'm3', sourceId: 'c3', conversationId: 'c3' }),
      0,
    );
    // Входящий high не выбивает срочные.
    store.push(
      snap(4, { priority: 'high', messageId: 'm4', sourceId: 'c4', conversationId: 'c4' }),
      0,
    );

    expect(
      useNotificationsToastStore.getState().personal.map((t) => t.snapshot.notificationId),
    ).toEqual(['n1', 'n2', 'n3']);
  });

  it('dismissBySource гасит и personal, и сводную actions по sourceId (#1624)', () => {
    const store = useNotificationsToastStore.getState();
    useNotificationsToastStore.setState({
      personal: [
        {
          key: 'a',
          snapshot: snap(1, { sourceId: 'letter-1' }),
          count: 1,
          attempt: 0,
          addedAt: Date.now(),
        },
        {
          key: 'b',
          snapshot: snap(2, { sourceId: 'letter-2' }),
          count: 1,
          attempt: 0,
          addedAt: Date.now(),
        },
      ],
      actions: { count: 1, latest: snap(3, { sourceId: 'letter-1' }) },
    });

    store.dismissBySource('letter-1');
    expect(useNotificationsToastStore.getState().personal.map((t) => t.key)).toEqual(['b']);
    expect(useNotificationsToastStore.getState().actions).toEqual({ count: 0, latest: null });
  });

  it('resetSession сбрасывает personal, actions, mutedConversations, snoozedConversations и dnd (W14-13)', () => {
    useNotificationsToastStore.setState({
      personal: [
        {
          key: 'a',
          snapshot: snap(1),
          count: 1,
          attempt: 0,
          addedAt: Date.now(),
        },
      ],
      actions: { count: 2, latest: snap(2) },
      mutedConversations: new Set(['c1']),
      snoozedConversations: new Set(['c2']),
      dnd: { enabled: false, start: '23:00', end: '07:00' },
    });

    useNotificationsToastStore.getState().resetSession();
    const next = useNotificationsToastStore.getState();
    expect(next.personal).toEqual([]);
    expect(next.actions).toEqual({ count: 0, latest: null });
    expect(next.mutedConversations.size).toBe(0);
    expect(next.snoozedConversations.size).toBe(0);
    expect(next.dnd).toEqual({ enabled: true, start: '22:00', end: '08:00' });
  });

  it('озвучивает показанный тост в браузере и молчит для wave, десктопа и вытесненного не-urgent (#2017)', () => {
    playNotificationSoundMock.mockClear();
    isDesktopShellMock.mockReturnValue(false);
    useNotificationsToastStore.setState({ personal: [], actions: { count: 0, latest: null } });
    const store = useNotificationsToastStore.getState();

    // Обычный тост в браузере — звук срабатывает.
    store.push(snap(1, { priority: 'high', messageId: 'm1' }), 0);
    expect(playNotificationSoundMock).toHaveBeenCalledWith({
      urgent: false,
      dedupKey: 'toast:m1:0',
    });

    // Мягкая сводная волна `wave` — беззвучна.
    playNotificationSoundMock.mockClear();
    store.push(snap(2, { priority: 'medium', sourceId: 'wave', messageId: null }), 0);
    expect(playNotificationSoundMock).not.toHaveBeenCalled();

    // В десктоп-оболочке `toast-store` звук не дублирует (его играет `desktopShowPopup`).
    isDesktopShellMock.mockReturnValue(true);
    store.push(
      snap(3, { priority: 'high', messageId: 'm3', sourceId: 'c3', conversationId: 'c3' }),
      0,
    );
    expect(playNotificationSoundMock).not.toHaveBeenCalled();
    isDesktopShellMock.mockReturnValue(false);

    // Если все 3 слота заняты urgent, отброшенный не-urgent звук не проигрывает.
    useNotificationsToastStore.setState({ personal: [] });
    store.push(
      snap(10, { priority: 'urgent', messageId: 'u1', sourceId: 'u1', conversationId: 'u1' }),
      0,
    );
    store.push(
      snap(11, { priority: 'urgent', messageId: 'u2', sourceId: 'u2', conversationId: 'u2' }),
      0,
    );
    store.push(
      snap(12, { priority: 'urgent', messageId: 'u3', sourceId: 'u3', conversationId: 'u3' }),
      0,
    );
    playNotificationSoundMock.mockClear();
    store.push(
      snap(13, { priority: 'high', messageId: 'h4', sourceId: 'h4', conversationId: 'h4' }),
      0,
    );
    expect(playNotificationSoundMock).not.toHaveBeenCalled();
  });
});
