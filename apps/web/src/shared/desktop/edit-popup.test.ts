// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotificationSnapshot } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

const h = vi.hoisted(() => ({
  api: vi.fn(),
  show: vi.fn<(payload: unknown) => Promise<string>>(async () => 'sent'),
}));

vi.mock('../api-client.js', () => ({ api: (...args: unknown[]) => h.api(...args) }));
vi.mock('./desktop-bridge.js', () => ({
  desktopShowPopup: (payload: unknown) => h.show(payload),
  desktopDismissPopups: vi.fn(),
  desktopFlashTaskbar: vi.fn(),
  isDesktopShell: () => true,
}));

import { useAuthStore } from '../auth-store.js';
import { chatKeys } from '../chat/chat-keys.js';
import { resetSessionState } from '../session-reset.js';
import { resetOwnReadWatermarkForTests, syncOwnRead } from '../socket/read-sync.js';
import { showEditPopup } from './edit-popup.js';
import { resetPopupTargets, takePopupTarget } from './popup-targets.js';

const ME = '22222222-2222-4222-8222-222222222222';
const CONV = '33333333-3333-4333-8333-333333333333';
const MSG = '44444444-4444-4444-8444-444444444444';
const ROOT = '55555555-5555-4555-8555-555555555555';

function snap(over: Partial<NotificationSnapshot> = {}): NotificationSnapshot {
  return {
    notificationId: '66666666-6666-4666-8666-666666666666',
    userId: '22222222-2222-4222-8222-222222222222',
    priority: 'medium',
    kind: 'chat.message_edited',
    sourceId: CONV,
    conversationId: CONV,
    conversationTitle: 'Беседа',
    messageId: MSG,
    threadRootId: null,
    preview: 'новый текст',
    actorName: 'Петров Иван Сергеевич',
    ...over,
  };
}

const qc = new QueryClient();

function payload(): Record<string, unknown> {
  return h.show.mock.calls[0]![0] as unknown as Record<string, unknown>;
}

beforeEach(() => {
  useAuthStore.setState({ user: { id: ME } as never });
});

afterEach(() => {
  h.api.mockReset();
  h.show.mockClear();
  resetPopupTargets();
  useAuthStore.setState({ user: null } as never);
});

describe('попап о правке (#1079, #1624)', () => {
  it('аватар и имя автора из кэша сообщений БЕЗ сетевого lookup, текст — «Изменено: …»', async () => {
    const client = new QueryClient();
    client.setQueryData(chatKeys.messages(CONV), {
      pages: [
        {
          items: [
            {
              id: MSG,
              author: {
                id: 'a',
                displayName: 'Петров Иван Сергеевич',
                avatarUrl: '/api/v1/files/f/content?exp=1&sig=s',
              },
            },
          ],
          nextCursor: null,
        },
      ],
      pageParams: [undefined],
    });

    await showEditPopup(client, snap(), CONV, { inActiveChat: true });

    expect(h.api).not.toHaveBeenCalled();
    expect(payload()).toMatchObject({
      id: `edit:${MSG}`,
      title: 'Петров Иван',
      avatarUrl: `${window.location.origin}/api/v1/files/f/content?exp=1&sig=s`,
      preview: ui.desktop.popupEdited('новый текст'),
      urgent: false,
      inActiveChat: true,
    });
  });

  it('если actorName есть в снимке, а кэш пуст — показывает попап без HTTP lookup-шторма', async () => {
    await showEditPopup(qc, snap(), CONV);

    expect(h.api).not.toHaveBeenCalled();
    expect(payload().title).toBe('Петров Иван');
    expect(payload().avatarUrl).toBeUndefined();
  });

  it('редкий fallback lookup при отсутствии actorName и кэша подгружает автора и аватар', async () => {
    h.api.mockResolvedValue({
      items: [
        {
          id: MSG,
          author: {
            id: 'a',
            displayName: 'Петров Иван Сергеевич',
            avatarUrl: '/api/v1/files/f/content?exp=1&sig=s',
          },
        },
      ],
    });

    await showEditPopup(qc, snap({ actorName: null }), CONV);

    expect(h.api).toHaveBeenCalledWith(`/chat/conversations/${CONV}/messages/lookup?ids=${MSG}`);
    expect(payload().title).toBe('Петров Иван');
    expect(payload().avatarUrl).toBe(
      `${window.location.origin}/api/v1/files/f/content?exp=1&sig=s`,
    );
  });

  it('без имени и сообщения — прежний заголовок вида события, без запроса', async () => {
    await showEditPopup(qc, snap({ actorName: null, messageId: null }), CONV);

    expect(h.api).not.toHaveBeenCalled();
    expect(payload().title).toBe(ui.notifications.kindTitles['chat.message_edited']);
  });

  it('правка в группе (#1080): название беседы в заголовке, автор перед текстом', async () => {
    h.api.mockRejectedValue(new Error('offline'));
    const group = new QueryClient();
    group.setQueryData(chatKeys.conversations(), {
      items: [{ id: CONV, type: 'group', title: 'Проект Альфа', membersPreview: [] }],
      nextCursor: null,
    });

    await showEditPopup(group, snap(), CONV);

    expect(payload().title).toBe('Проект Альфа');
    expect(payload().preview).toBe(ui.desktop.popupEditedBy('Петров Иван', 'новый текст'));
  });

  it('правка ответа в обсуждении запоминает тред для быстрого ответа (#1077)', async () => {
    h.api.mockResolvedValue({ items: [] });

    await showEditPopup(qc, snap({ threadRootId: ROOT }), CONV);

    expect(takePopupTarget(`edit:${MSG}`)).toEqual({
      userId: ME,
      conversationId: CONV,
      conversationType: null,
      threadRootId: ROOT,
      messageId: MSG,
      seq: null,
    });
    expect(payload().threadRootId).toBe(ROOT);
    expect(payload().priority).toBe('medium');
  });

  it('ownReadWatermark гасит попап правки, если сообщение прочитано после правки (#1624)', async () => {
    resetOwnReadWatermarkForTests();
    const editedAt = '2026-12-16T12:00:00.000Z';
    syncOwnRead(CONV, 10, Date.parse('2026-12-16T12:01:00.000Z'));

    await showEditPopup(qc, snap({ messageSeq: 5, sourceUpdatedAt: editedAt }), CONV);

    expect(h.api).not.toHaveBeenCalled();
    expect(h.show).not.toHaveBeenCalled();
    expect(takePopupTarget(`edit:${MSG}`)).toBeUndefined();
    resetOwnReadWatermarkForTests();
  });

  it('при masked: true обезличивает попап правки без lookup и canReply (W15-12)', async () => {
    await showEditPopup(qc, snap({ masked: true, actorName: null }), CONV);

    expect(h.api).not.toHaveBeenCalled();
    expect(payload()).toMatchObject({
      id: `edit:${MSG}`,
      title: 'Nodus',
      preview: ui.mobile.push.redactedGeneric,
      canReply: false,
    });
    expect(payload().avatarUrl).toBeUndefined();
    expect(takePopupTarget(`edit:${MSG}`)).toBeUndefined();
  });

  it('при смене сессии во время fallback lookup попап не всплывает (W15-13)', async () => {
    let resolveLookup: ((value: unknown) => void) | undefined;
    h.api.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLookup = resolve;
        }),
    );

    const pending = showEditPopup(qc, snap({ actorName: null }), CONV);
    resetSessionState(ME);
    useAuthStore.setState({ user: null } as never);
    resolveLookup?.({
      items: [{ id: MSG, author: { id: 'a', displayName: 'Автор', avatarUrl: null } }],
    });
    await pending;

    expect(h.show).not.toHaveBeenCalled();
  });

  it('если экран заблокирован во время fallback lookup, отправляет обезличенный попап (W15-11)', async () => {
    const { resetAttentionForTests } = await import('../attention/attention-store.js');
    let resolveLookup: ((value: unknown) => void) | undefined;
    h.api.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLookup = resolve;
        }),
    );

    const pending = showEditPopup(qc, snap({ actorName: null }), CONV);
    resetAttentionForTests({ systemLocked: true });
    resolveLookup?.({
      items: [{ id: MSG, author: { id: 'a', displayName: 'Секретный Автор', avatarUrl: null } }],
    });
    await pending;
    resetAttentionForTests();

    expect(payload()).toMatchObject({
      title: 'Nodus',
      preview: ui.mobile.push.redactedGeneric,
      canReply: false,
    });
  });
});
