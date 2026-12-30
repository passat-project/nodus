// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationUnreadAnchors } from '@nodus/contracts';

import { useJumpStore } from './jump-store.js';
import { FeedCornerAnchors } from './feed-corner-buttons.js';

const mutateReactions = vi.fn();
const mutateReactionsAsync = vi.fn();
const mutateMentions = vi.fn();
const useUnreadAnchorsMock = vi.fn<
  (id: string, enabled?: boolean) => { data: ConversationUnreadAnchors | undefined }
>(() => ({ data: mockAnchors }));
let lastTrackerOnSeen: ((ids: string[]) => unknown) | undefined;
let mockAnchors: ConversationUnreadAnchors | undefined = undefined;

vi.mock('@nodus/ui/components/message-scroller', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useMessageScrollerScrollable: () => ({ start: false, end: true }),
  };
});

vi.mock('./unread-anchors-api.js', () => ({
  useUnreadAnchors: (id: string, enabled?: boolean) => useUnreadAnchorsMock(id, enabled),
  useMarkReactionsRead: () => ({ mutate: mutateReactions, mutateAsync: mutateReactionsAsync }),
  useMarkMentionsRead: () => ({ mutate: mutateMentions }),
}));

vi.mock('./use-reaction-read-tracker.js', () => ({
  useReactionReadTracker: (opts: { onSeen?: (ids: string[]) => unknown }) => {
    lastTrackerOnSeen = opts.onSeen;
  },
}));

const CONV = '11111111-1111-4111-8111-111111111111';
const MSG_REACT = '22222222-2222-4222-8222-222222222222';
const MSG_MENTION = '33333333-3333-4333-8333-333333333333';

function wrap(ui: React.ReactElement) {
  const qc = new QueryClient();
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

afterEach(cleanup);

beforeEach(() => {
  vi.clearAllMocks();
  useJumpStore.setState({ target: null });
  mockAnchors = {
    reactions: [{ messageId: MSG_REACT, seq: 10, threadRootId: null, count: 3 }],
    mentions: [{ messageId: MSG_MENTION, seq: 15, threadRootId: null }],
    unreadReactionsCount: 3,
    unreadMentionsCount: 1,
  };
});

describe('FeedCornerAnchors (#1845)', () => {
  it('отображает кнопки ♥ и @ со счётчиками и прыгает по клику к самым старым якорям', () => {
    const viewportRef = createRef<HTMLDivElement>();
    wrap(<FeedCornerAnchors conversationId={CONV} viewportRef={viewportRef} />);

    const reactBtn = screen.getByRole('button', { name: /реакци/i });
    const mentionBtn = screen.getByRole('button', { name: /упоминан/i });
    expect(reactBtn.textContent).toContain('3');
    expect(mentionBtn.textContent).toContain('1');

    fireEvent.click(reactBtn);
    expect(useJumpStore.getState().target).toEqual(
      expect.objectContaining({ conversationId: CONV, messageId: MSG_REACT }),
    );
    expect(mutateReactions).toHaveBeenCalledWith({ messageIds: [MSG_REACT] });

    fireEvent.click(mentionBtn);
    expect(useJumpStore.getState().target).toEqual(
      expect.objectContaining({ conversationId: CONV, messageId: MSG_MENTION }),
    );
  });

  it('скрыт в режиме readOnly и при отсутствии якорей', () => {
    const viewportRef = createRef<HTMLDivElement>();
    const { container } = wrap(
      <FeedCornerAnchors conversationId={CONV} viewportRef={viewportRef} readOnly />,
    );
    expect(container.firstChild).toBeNull();

    mockAnchors = {
      reactions: [],
      mentions: [],
      unreadReactionsCount: 0,
      unreadMentionsCount: 0,
    };
    const res2 = wrap(<FeedCornerAnchors conversationId={CONV} viewportRef={viewportRef} />);
    expect(res2.container.firstChild).toBeNull();
  });

  it('передаёт threadRootId при переходе по ♥ и при автогашении реакций в треде (#1845)', () => {
    const ROOT = '44444444-4444-4444-8444-444444444444';
    const onOpenThread = vi.fn();
    mockAnchors = {
      reactions: [{ messageId: MSG_REACT, seq: 10, threadRootId: ROOT, count: 2 }],
      mentions: [],
      unreadReactionsCount: 2,
      unreadMentionsCount: 0,
    };
    const viewportRef = createRef<HTMLDivElement>();
    wrap(
      <FeedCornerAnchors
        conversationId={CONV}
        viewportRef={viewportRef}
        onOpenThread={onOpenThread}
        fallbackReactionsCount={2}
      />,
    );

    expect(useUnreadAnchorsMock).toHaveBeenCalledWith(CONV, true);
    fireEvent.click(screen.getByRole('button', { name: /реакци/i }));
    expect(onOpenThread).toHaveBeenCalledWith(ROOT);
    expect(mutateReactions).toHaveBeenCalledWith({ messageIds: [MSG_REACT], threadRootId: ROOT });

    // Внутри панели треда автогашение просмотренной реакции также передаёт threadRootId.
    cleanup();
    wrap(
      <FeedCornerAnchors
        conversationId={CONV}
        threadRootId={ROOT}
        viewportRef={viewportRef}
        fallbackReactionsCount={2}
      />,
    );
    lastTrackerOnSeen?.([MSG_REACT]);
    expect(mutateReactionsAsync).toHaveBeenCalledWith({
      messageIds: [MSG_REACT],
      threadRootId: ROOT,
    });
  });
});
