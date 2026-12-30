import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, MessagePin, Paginated, RealtimeEnvelope } from '@nodus/contracts';

import { chatKeys } from './chat-keys.js';
import { applyWsMessageDeleted, resetDeletedMessagesState } from './deleted-messages-state.js';
import { prunePinsInCache, shouldInvalidatePinsOnMessageEvent } from './pin-cache.js';
import { createRealtimeInvalidator } from '../socket/socket-invalidation.js';

const CONV = '00000000-0000-4000-8000-000000000010';
const MSG_PINNED = '00000000-0000-4000-8000-000000000021';
const MSG_OTHER = '00000000-0000-4000-8000-000000000022';
const AUTHOR = '00000000-0000-4000-8000-000000000031';

function makeMessage(id: string, overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id,
    conversationId: CONV,
    seq: 1,
    kind: 'text',
    text: 'Закреплённое сообщение',
    textFormat: 'plain',
    author: { id: AUTHOR, displayName: 'Сотрудник', avatarUrl: null },
    createdAt: '2026-12-30T10:00:00.000Z',
    editedAt: null,
    deletedAt: null,
    replyToId: null,
    reply: null,
    threadRootId: null,
    threadRepliesCount: 0,
    forwardedFrom: null,
    attachments: [],
    reactions: [],
    pinned: true,
    urgent: false,
    favorited: false,
    readBy: [],
    linkPreviews: [],
    poll: null,
    block: null,
    ...overrides,
  } as ChatMessage;
}

function makePin(id: string): MessagePin {
  return {
    message: makeMessage(id),
    pinnedBy: { id: AUTHOR, displayName: 'Сотрудник', avatarUrl: null },
    pinnedAt: '2026-12-30T10:01:00.000Z',
  };
}

function envelope(type: string, payload: Record<string, unknown>): RealtimeEnvelope {
  return {
    type,
    seq: 1,
    ts: '2026-12-30T10:02:00.000Z',
    actorId: AUTHOR,
    payload,
  };
}

describe('pin-cache и живая синхронизация закрепов при WS delete/edit (#2060)', () => {
  afterEach(() => {
    resetDeletedMessagesState();
    vi.useRealTimers();
  });

  it('prunePinsInCache удаляет только указанное сообщение и сохраняет предыдущий снапшот', () => {
    const qc = new QueryClient();
    const initial: Paginated<MessagePin> = {
      items: [makePin(MSG_PINNED), makePin(MSG_OTHER)],
      nextCursor: null,
    };
    qc.setQueryData(chatKeys.pins(CONV), initial);

    const res = prunePinsInCache(qc, CONV, new Set([MSG_PINNED]));

    expect(res.removed).toBe(true);
    expect(res.previous).toEqual(initial);
    expect(
      qc.getQueryData<Paginated<MessagePin>>(chatKeys.pins(CONV))?.items.map((p) => p.message.id),
    ).toEqual([MSG_OTHER]);
  });

  it('applyWsMessageDeleted мгновенно убирает удалённое сообщение из кэша закрепов', () => {
    const qc = new QueryClient();
    qc.setQueryData<Paginated<MessagePin>>(chatKeys.pins(CONV), {
      items: [makePin(MSG_PINNED)],
      nextCursor: null,
    });
    qc.setQueryData<Paginated<ChatMessage>>(chatKeys.messages(CONV), {
      items: [makeMessage(MSG_PINNED)],
      nextCursor: null,
    });

    applyWsMessageDeleted(qc, CONV, MSG_PINNED, true);

    expect(qc.getQueryData<Paginated<MessagePin>>(chatKeys.pins(CONV))?.items).toEqual([]);
  });

  it('chat.message_deleted: удалённое закреплённое сообщение чистит кэш закрепов и инвалидирует pins без F5', () => {
    vi.useFakeTimers();
    const qc = new QueryClient();
    qc.setQueryData<Paginated<MessagePin>>(chatKeys.pins(CONV), {
      items: [makePin(MSG_PINNED)],
      nextCursor: null,
    });
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries').mockResolvedValue();
    const invalidator = createRealtimeInvalidator(qc);

    invalidator.handle(
      envelope('chat.message_deleted', {
        conversationId: CONV,
        messageId: MSG_PINNED,
        obliterated: true,
        wasPinned: true,
      }),
    );

    // Мгновенное удаление из кэша закрепов ещё до срабатывания окна батчера.
    expect(qc.getQueryData<Paginated<MessagePin>>(chatKeys.pins(CONV))?.items).toEqual([]);

    vi.advanceTimersByTime(1_000);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: chatKeys.pins(CONV) });
    invalidator.dispose();
  });

  it('chat.message_deleted для обычного незакреплённого сообщения НЕ вызывает лишний GET /pins', () => {
    vi.useFakeTimers();
    const qc = new QueryClient();
    qc.setQueryData<Paginated<MessagePin>>(chatKeys.pins(CONV), {
      items: [makePin(MSG_PINNED)],
      nextCursor: null,
    });
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries').mockResolvedValue();
    const invalidator = createRealtimeInvalidator(qc);

    invalidator.handle(
      envelope('chat.message_deleted', {
        conversationId: CONV,
        messageId: MSG_OTHER,
        obliterated: true,
      }),
    );
    vi.advanceTimersByTime(1_000);

    expect(qc.getQueryData<Paginated<MessagePin>>(chatKeys.pins(CONV))?.items).toHaveLength(1);
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: chatKeys.pins(CONV) });
    invalidator.dispose();
  });

  it('chat.message_edited обновляет кэш закрепов только если отредактировано закреплённое сообщение', () => {
    vi.useFakeTimers();
    const qc = new QueryClient();
    qc.setQueryData<Paginated<MessagePin>>(chatKeys.pins(CONV), {
      items: [makePin(MSG_PINNED)],
      nextCursor: null,
    });
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries').mockResolvedValue();
    const invalidator = createRealtimeInvalidator(qc);

    invalidator.handle(
      envelope('chat.message_edited', { conversationId: CONV, messageId: MSG_OTHER }),
    );
    vi.advanceTimersByTime(1_000);
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: chatKeys.pins(CONV) });

    invalidator.handle(
      envelope('chat.message_edited', { conversationId: CONV, messageId: MSG_PINNED }),
    );
    vi.advanceTimersByTime(1_000);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: chatKeys.pins(CONV) });
    invalidator.dispose();
  });

  it('shouldInvalidatePinsOnMessageEvent возвращает true, если pins сейчас загружается', () => {
    const qc = new QueryClient();
    vi.spyOn(qc, 'getQueryState').mockReturnValue({ fetchStatus: 'fetching' } as never);
    expect(shouldInvalidatePinsOnMessageEvent(qc, CONV, { messageId: MSG_OTHER })).toBe(true);
  });
});
