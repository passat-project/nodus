import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  api: vi.fn(),
  settle: vi.fn(),
  syncOwnRead: vi.fn(),
  conversationType: undefined as string | undefined,
}));

vi.mock('../api-client.js', () => ({ api: (...args: unknown[]) => h.api(...args) }));
vi.mock('../chat/read-receipt-cache.js', () => ({
  applyReadReceipt: (...args: unknown[]) => h.settle(...args),
}));
vi.mock('../socket/read-sync.js', () => ({
  syncOwnRead: (...args: unknown[]) => h.syncOwnRead(...args),
}));
vi.mock('../chat/chat-queries.js', () => ({
  cachedConversation: (_client: unknown, id: string) =>
    h.conversationType ? { id, type: h.conversationType } : undefined,
}));

import { useAuthStore } from '../auth-store.js';
import { resetSessionState } from '../session-reset.js';
import { rememberPopupTarget, resetPopupTargets } from './popup-targets.js';
import { sendPopupReply } from './popup-reply.js';

const ME = '99999999-9999-4999-8999-999999999999';
const OTHER = '88888888-8888-4888-8888-888888888888';
const CONV = '11111111-1111-4111-8111-111111111111';
const MSG = '22222222-2222-4222-8222-222222222222';
const ROOT = '33333333-3333-4333-8333-333333333333';

type Call = [string, { method?: string; body?: Record<string, unknown> } | undefined];

function sendCall(): Call | undefined {
  return (h.api.mock.calls as Call[]).find(
    ([path, init]) => init?.method === 'POST' && path.endsWith('/messages'),
  );
}

function readCall(): Call | undefined {
  return (h.api.mock.calls as Call[]).find(([path]) => path.endsWith('/read'));
}

describe('sendPopupReply — адресат ответа из попапа (#1077)', () => {
  const client = new QueryClient();

  beforeEach(() => {
    useAuthStore.setState({ user: { id: ME } as never });
    h.api.mockImplementation(async (path: string) =>
      path.includes('/lookup') ? { items: [] } : { id: 'sent', seq: 50 },
    );
  });

  afterEach(() => {
    h.api.mockReset();
    h.settle.mockReset();
    h.conversationType = undefined;
    resetPopupTargets();
    useAuthStore.setState({ user: null } as never);
  });

  it('ответ на сообщение обсуждения уходит в его тред с цитатой replyToId', async () => {
    h.conversationType = 'project_channel';
    rememberPopupTarget(MSG, { conversationId: CONV, threadRootId: ROOT, messageId: MSG, seq: 7 });

    await sendPopupReply(client, { id: MSG, conversationId: CONV, text: 'Принято' }, vi.fn());

    const [path, init] = sendCall()!;
    expect(path).toBe(`/chat/conversations/${CONV}/messages`);
    expect(init?.body).toEqual({
      text: 'Принято',
      urgent: false,
      threadRootId: ROOT,
      replyToId: MSG,
    });
  });

  it('ответ на корневой пост канала уходит в обсуждение этого поста без дублирования replyToId', async () => {
    h.conversationType = 'project_channel';
    rememberPopupTarget(MSG, { conversationId: CONV, threadRootId: null, messageId: MSG, seq: 7 });

    await sendPopupReply(client, { id: MSG, conversationId: CONV, text: 'Ок' }, vi.fn());

    expect(sendCall()![1]?.body).toEqual({ text: 'Ок', urgent: false, threadRootId: MSG });
  });

  it('личная или групповая беседа — лента с цитатой replyToId, без ключа threadRootId', async () => {
    h.conversationType = 'group';
    rememberPopupTarget(MSG, { conversationId: CONV, threadRootId: null, messageId: MSG, seq: 7 });

    await sendPopupReply(client, { id: MSG, conversationId: CONV, text: 'Да' }, vi.fn());

    expect(sendCall()![1]?.body).toEqual({ text: 'Да', urgent: false, replyToId: MSG });
  });

  it('промах реестра: тред берётся из lookup сообщения, префикс правки снят', async () => {
    h.api.mockImplementation(async (path: string) =>
      path.includes('/lookup')
        ? { items: [{ id: MSG, threadRootId: ROOT, seq: 9 }] }
        : { id: 'sent', seq: 50 },
    );

    await sendPopupReply(client, { id: `edit:${MSG}`, conversationId: CONV, text: 'Ок' }, vi.fn());

    const lookup = (h.api.mock.calls as Call[]).find(([path]) => path.includes('/lookup'));
    expect(lookup?.[0]).toBe(`/chat/conversations/${CONV}/messages/lookup?ids=${MSG}`);
    expect(sendCall()![1]?.body).toMatchObject({ threadRootId: ROOT });
  });

  it('запись реестра чужой беседы не применяется — цель уточняется lookup с replyToId', async () => {
    rememberPopupTarget(MSG, {
      conversationId: '44444444-4444-4444-8444-444444444444',
      threadRootId: ROOT,
      messageId: MSG,
      seq: 7,
    });

    await sendPopupReply(client, { id: MSG, conversationId: CONV, text: 'Ок' }, vi.fn());

    expect(sendCall()![1]?.body).toEqual({ text: 'Ок', urgent: false, replyToId: MSG });
  });

  it('id попапа не UUID — без lookup, ответ в ленту без replyToId', async () => {
    await sendPopupReply(client, { id: '../../admin', conversationId: CONV, text: 'Ок' }, vi.fn());

    expect((h.api.mock.calls as Call[]).some(([path]) => path.includes('/lookup'))).toBe(false);
    expect(sendCall()![1]?.body).toEqual({ text: 'Ок', urgent: false });
  });

  it('сбой lookup не мешает ответу: уходит в ленту с replyToId', async () => {
    h.api.mockImplementation(async (path: string) => {
      if (path.includes('/lookup')) throw new Error('offline');
      return { id: 'sent', seq: 50 };
    });

    await sendPopupReply(client, { id: MSG, conversationId: CONV, text: 'Ок' }, vi.fn());

    expect(sendCall()![1]?.body).toEqual({ text: 'Ок', urgent: false, replyToId: MSG });
  });

  it('удалённое сообщение-оригинал (404) — автоматический повтор отправки без replyToId (#1844)', async () => {
    h.conversationType = 'direct';
    rememberPopupTarget(MSG, { conversationId: CONV, threadRootId: null, messageId: MSG, seq: 7 });
    let attempts = 0;
    h.api.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (init?.method === 'POST' && path.endsWith('/messages')) {
        attempts += 1;
        if (attempts === 1)
          throw Object.assign(new Error('Reply target not found'), { status: 404 });
        return { id: 'sent', seq: 50 };
      }
      return { upToSeq: 7, unreadCount: 0 };
    });
    const onFailure = vi.fn();

    await sendPopupReply(client, { id: MSG, conversationId: CONV, text: 'Ответ' }, onFailure);

    const posts = (h.api.mock.calls as Call[]).filter(
      ([path, init]) => init?.method === 'POST' && path.endsWith('/messages'),
    );
    expect(posts).toHaveLength(2);
    expect(posts[0]![1]?.body).toEqual({ text: 'Ответ', urgent: false, replyToId: MSG });
    expect(posts[1]![1]?.body).toEqual({ text: 'Ответ', urgent: false });
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('сбой отправки открывает место ответа (тред) для повтора в композере', async () => {
    rememberPopupTarget(MSG, { conversationId: CONV, threadRootId: ROOT, messageId: MSG, seq: 7 });
    h.api.mockRejectedValue(new Error('500'));
    const onFailure = vi.fn();

    await sendPopupReply(client, { id: MSG, conversationId: CONV, text: 'Ок' }, onFailure);

    expect(onFailure).toHaveBeenCalledWith(CONV, ROOT);
  });
});

describe('sendPopupReply — ответ гасит непрочитанность (#1078)', () => {
  const client = new QueryClient();

  beforeEach(() => {
    useAuthStore.setState({ user: { id: ME } as never });
    h.api.mockImplementation(async (path: string) =>
      path.includes('/lookup') ? { items: [] } : { id: 'sent', seq: 50 },
    );
  });

  afterEach(() => {
    h.api.mockReset();
    h.settle.mockReset();
    h.syncOwnRead.mockReset();
    h.conversationType = undefined;
    resetPopupTargets();
    useAuthStore.setState({ user: null } as never);
  });

  it('ответ в обсуждении квитирует тред до отвеченного сообщения', async () => {
    h.conversationType = 'group';
    rememberPopupTarget(MSG, { conversationId: CONV, threadRootId: ROOT, messageId: MSG, seq: 7 });
    const receipt = { upToSeq: 7, lastSeq: 7, unreadCount: 0 };
    h.api.mockImplementation(async (path: string) =>
      path.includes('/lookup')
        ? { items: [] }
        : path.endsWith('/read')
          ? receipt
          : { id: 'sent', seq: 50 },
    );

    await sendPopupReply(client, { id: MSG, conversationId: CONV, text: 'Ок' }, vi.fn());

    const [path, init] = readCall()!;
    expect(path).toBe(`/chat/conversations/${CONV}/read`);
    expect(init?.body).toEqual({ upToSeq: 7, threadRootId: ROOT });
    // В кэш ложится остаток из ответа сервера (#1127) с областью треда и syncOwnRead (#1677).
    await vi.waitFor(() => {
      expect(h.syncOwnRead).toHaveBeenCalledWith(CONV, 7, undefined);
      expect(h.settle).toHaveBeenCalledWith(client, CONV, receipt, { threadRootId: ROOT });
    });
  });

  it('пост канала: ответ уходит в обсуждение, квитанция — в ленту поста с threadStates (#1677)', async () => {
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    rememberPopupTarget(MSG, {
      conversationId: CONV,
      conversationType: 'project_channel',
      threadRootId: null,
      messageId: MSG,
      seq: 12,
    });
    const receipt = { upToSeq: 12, lastSeq: 50, unreadCount: 0 };
    h.api.mockImplementation(async (path: string) =>
      path.includes('/lookup')
        ? { items: [] }
        : path.endsWith('/read')
          ? receipt
          : { id: 'sent', seq: 50 },
    );

    await sendPopupReply(client, { id: MSG, conversationId: CONV, text: 'Ок' }, vi.fn());

    expect(sendCall()![1]?.body).toMatchObject({ threadRootId: MSG });
    expect(readCall()![1]?.body).toEqual({ upToSeq: 12 });
    await vi.waitFor(() => {
      expect(h.syncOwnRead).toHaveBeenCalledWith(CONV, 12, undefined);
      expect(h.settle).toHaveBeenCalledWith(client, CONV, receipt, { threadRootId: null });
      expect(invalidate).toHaveBeenCalled();
    });
    invalidate.mockRestore();
  });

  it('ответ внутри треда канала не двигает общий syncOwnRead (#1677)', async () => {
    rememberPopupTarget(MSG, {
      conversationId: CONV,
      conversationType: 'project_channel',
      threadRootId: ROOT,
      messageId: MSG,
      seq: 18,
    });
    const receipt = { upToSeq: 18, lastSeq: 50, unreadCount: 1 };
    h.api.mockImplementation(async (path: string) =>
      path.includes('/lookup')
        ? { items: [] }
        : path.endsWith('/read')
          ? receipt
          : { id: 'sent', seq: 50 },
    );

    await sendPopupReply(client, { id: MSG, conversationId: CONV, text: 'Ок' }, vi.fn());

    expect(readCall()![1]?.body).toEqual({ upToSeq: 18, threadRootId: ROOT });
    await vi.waitFor(() => {
      expect(h.settle).toHaveBeenCalledWith(client, CONV, receipt, { threadRootId: ROOT });
    });
    expect(h.syncOwnRead).not.toHaveBeenCalled();
  });

  it('seq отвеченного неизвестен (попап из журнала) — квитанция до самого ответа', async () => {
    rememberPopupTarget(`edit:${MSG}`, {
      conversationId: CONV,
      threadRootId: null,
      messageId: MSG,
      seq: null,
    });

    await sendPopupReply(client, { id: `edit:${MSG}`, conversationId: CONV, text: 'Ок' }, vi.fn());

    expect(readCall()![1]?.body).toEqual({ upToSeq: 50 });
  });

  it('сбой отправки — квитанции нет', async () => {
    rememberPopupTarget(MSG, { conversationId: CONV, threadRootId: null, messageId: MSG, seq: 7 });
    h.api.mockRejectedValue(new Error('500'));

    await sendPopupReply(client, { id: MSG, conversationId: CONV, text: 'Ок' }, vi.fn());

    expect(readCall()).toBeUndefined();
    expect(h.settle).not.toHaveBeenCalled();
  });

  it('сбой квитанции тих: кэш не трогается, ответ уже отправлен', async () => {
    rememberPopupTarget(MSG, { conversationId: CONV, threadRootId: null, messageId: MSG, seq: 7 });
    h.api.mockImplementation(async (path: string) => {
      if (path.endsWith('/read')) throw new Error('offline');
      return { id: 'sent', seq: 50 };
    });
    const onFailure = vi.fn();

    await sendPopupReply(client, { id: MSG, conversationId: CONV, text: 'Ок' }, onFailure);
    await Promise.resolve();

    expect(onFailure).not.toHaveBeenCalled();
    expect(h.settle).not.toHaveBeenCalled();
  });

  it('при анонимной сессии или смене аккаунта во время lookup ответ и квитанция не отправляются (W15-10)', async () => {
    useAuthStore.setState({ user: null } as never);
    await sendPopupReply(client, { id: MSG, conversationId: CONV, text: 'Ок' }, vi.fn());
    expect(h.api).not.toHaveBeenCalled();

    useAuthStore.setState({ user: { id: ME } as never });
    let resolveLookup: ((value: unknown) => void) | undefined;
    h.api.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLookup = resolve;
        }),
    );
    const pending = sendPopupReply(client, { id: MSG, conversationId: CONV, text: 'Ок' }, vi.fn());
    resetSessionState(ME);
    useAuthStore.setState({ user: { id: OTHER } as never });
    resolveLookup?.({ items: [{ id: MSG, threadRootId: null, seq: 9 }] });
    await pending;
    expect(sendCall()).toBeUndefined();
    expect(readCall()).toBeUndefined();
  });
});
