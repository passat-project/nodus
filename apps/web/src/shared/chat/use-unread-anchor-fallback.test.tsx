// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';

import { UnreadAnchor } from './use-unread-anchor.js';
import type { FeedWindowApi } from './use-feed-window.js';

vi.mock('./scroll-jump.js', () => ({ scrollMessageIntoView: vi.fn() }));

/** Минимальное сообщение для проверки fallback-посадки якоря на дно (#1868). */
const msg = (id: string, seq: number): ChatMessage =>
  ({
    id,
    conversationId: 'c1',
    seq,
    clientMessageId: `client-${id}`,
    author: { id: 'u1', displayName: 'u1', avatarUrl: null },
    text: 'текст',
    replyToId: null,
    reply: null,
    threadRootId: null,
    threadRepliesCount: 0,
    reactions: [],
    attachments: [],
    editedAt: null,
    deletedAt: null,
    pinned: false,
    forwardedFrom: null,
    readAt: null,
    readBy: [],
    urgent: false,
    mentionedUserIds: [],
    linkPreview: null,
    createdAt: '2026-12-25T09:00:00Z',
  }) as ChatMessage;

/** Заглушка API окна ленты для проверки веток `isTailMounted` / `revealTail`. */
function mockFeedWindow(overrides: Partial<FeedWindowApi> = {}): FeedWindowApi {
  return {
    reveal: () => false,
    revealTail: () => false,
    restore: () => false,
    mountAround: () => false,
    isTailMounted: () => true,
    scrollTarget: () => null,
    afterScroll: () => undefined,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('UnreadAnchor — fallback на дно при отсутствии цели (#1868)', () => {
  it('хвост смонтирован, но anchorSeq=null: ставит scrollTop на дно и зовёт afterScroll в microtask', async () => {
    const onAnchored = vi.fn();
    const afterScroll = vi.fn();
    const viewport = document.createElement('div');
    Object.defineProperty(viewport, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(viewport, 'clientHeight', { value: 600, configurable: true });
    viewport.scrollTop = 0;

    render(
      <UnreadAnchor
        items={[msg('m1', 1), msg('m2', 2)]}
        isLoading={false}
        isFetching={false}
        anchorSeq={null}
        jump={null}
        viewportRef={{ current: viewport }}
        feedWindow={mockFeedWindow({ afterScroll })}
        onAnchored={onAnchored}
      />,
    );

    expect(viewport.scrollTop).toBe(1400);
    expect(afterScroll).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(afterScroll).toHaveBeenCalledTimes(1);
    expect(onAnchored).toHaveBeenCalledTimes(1);
  });

  it('хвост не смонтирован и jump-цель отсутствует в кэше: зовёт revealTail и ставит scrollTop на дно', () => {
    const viewport = document.createElement('div');
    Object.defineProperty(viewport, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(viewport, 'clientHeight', { value: 600, configurable: true });
    viewport.scrollTop = 0;
    const revealTail = vi.fn((onReady: () => void) => {
      onReady();
      return true;
    });

    render(
      <UnreadAnchor
        items={[msg('m1', 1), msg('m2', 2)]}
        isLoading={false}
        isFetching={false}
        anchorSeq={null}
        jump={{ messageId: 'missing', nonce: 9 }}
        viewportRef={{ current: viewport }}
        feedWindow={mockFeedWindow({ isTailMounted: () => false, revealTail })}
        onAnchored={vi.fn()}
      />,
    );

    expect(revealTail).toHaveBeenCalledTimes(1);
    expect(viewport.scrollTop).toBe(1400);
  });
});
