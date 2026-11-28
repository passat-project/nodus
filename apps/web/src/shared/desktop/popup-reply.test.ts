import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  api: vi.fn(),
  conversationType: undefined as string | undefined,
}));

vi.mock('../api-client.js', () => ({ api: (...args: unknown[]) => h.api(...args) }));
vi.mock('../chat/chat-queries.js', () => ({
  cachedConversation: (_client: unknown, id: string) =>
    h.conversationType ? { id, type: h.conversationType } : undefined,
}));

import { rememberPopupTarget, resetPopupTargets } from './popup-targets.js';
import { sendPopupReply } from './popup-reply.js';

const CONV = '11111111-1111-4111-8111-111111111111';
const MSG = '22222222-2222-4222-8222-222222222222';
const ROOT = '33333333-3333-4333-8333-333333333333';

type Call = [string, { method?: string; body?: Record<string, unknown> } | undefined];

function sendCall(): Call | undefined {
  return (h.api.mock.calls as Call[]).find(([, init]) => init?.method === 'POST');
}

describe('sendPopupReply — адресат ответа из попапа (#1077)', () => {
  const client = new QueryClient();

  beforeEach(() => {
    h.api.mockImplementation(async (path: string) =>
      path.includes('/lookup') ? { items: [] } : { id: 'sent', seq: 50 },
    );
  });

  afterEach(() => {
    h.api.mockReset();
    h.conversationType = undefined;
    resetPopupTargets();
  });

  it('ответ на сообщение обсуждения уходит в его тред', async () => {
    h.conversationType = 'project_channel';
    rememberPopupTarget(MSG, { conversationId: CONV, threadRootId: ROOT, messageId: MSG, seq: 7 });

    await sendPopupReply(client, { id: MSG, conversationId: CONV, text: 'Принято' }, vi.fn());

    const [path, init] = sendCall()!;
    expect(path).toBe(`/chat/conversations/${CONV}/messages`);
    expect(init?.body).toEqual({ text: 'Принято', urgent: false, threadRootId: ROOT });
  });

  it('ответ на корневой пост канала уходит в обсуждение этого поста', async () => {
    h.conversationType = 'project_channel';
    rememberPopupTarget(MSG, { conversationId: CONV, threadRootId: null, messageId: MSG, seq: 7 });

    await sendPopupReply(client, { id: MSG, conversationId: CONV, text: 'Ок' }, vi.fn());

    expect(sendCall()![1]?.body).toEqual({ text: 'Ок', urgent: false, threadRootId: MSG });
  });

  it('личная или групповая беседа — лента, без ключа threadRootId', async () => {
    h.conversationType = 'group';
    rememberPopupTarget(MSG, { conversationId: CONV, threadRootId: null, messageId: MSG, seq: 7 });

    await sendPopupReply(client, { id: MSG, conversationId: CONV, text: 'Да' }, vi.fn());

    expect(sendCall()![1]?.body).toEqual({ text: 'Да', urgent: false });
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

  it('запись реестра чужой беседы не применяется — цель уточняется lookup', async () => {
    rememberPopupTarget(MSG, {
      conversationId: '44444444-4444-4444-8444-444444444444',
      threadRootId: ROOT,
      messageId: MSG,
      seq: 7,
    });

    await sendPopupReply(client, { id: MSG, conversationId: CONV, text: 'Ок' }, vi.fn());

    expect(sendCall()![1]?.body).toEqual({ text: 'Ок', urgent: false });
  });

  it('id попапа не UUID — без lookup, ответ в ленту', async () => {
    await sendPopupReply(client, { id: '../../admin', conversationId: CONV, text: 'Ок' }, vi.fn());

    expect((h.api.mock.calls as Call[]).some(([path]) => path.includes('/lookup'))).toBe(false);
    expect(sendCall()![1]?.body).toEqual({ text: 'Ок', urgent: false });
  });

  it('сбой lookup не мешает ответу: уходит в ленту', async () => {
    h.api.mockImplementation(async (path: string) => {
      if (path.includes('/lookup')) throw new Error('offline');
      return { id: 'sent', seq: 50 };
    });

    await sendPopupReply(client, { id: MSG, conversationId: CONV, text: 'Ок' }, vi.fn());

    expect(sendCall()![1]?.body).toEqual({ text: 'Ок', urgent: false });
  });

  it('сбой отправки открывает место ответа (тред) для повтора в композере', async () => {
    rememberPopupTarget(MSG, { conversationId: CONV, threadRootId: ROOT, messageId: MSG, seq: 7 });
    h.api.mockRejectedValue(new Error('500'));
    const onFailure = vi.fn();

    await sendPopupReply(client, { id: MSG, conversationId: CONV, text: 'Ок' }, onFailure);

    expect(onFailure).toHaveBeenCalledWith(CONV, ROOT);
  });
});
