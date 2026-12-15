// @vitest-environment jsdom
import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MessageScroller, MessageScrollerProvider } from '@nodus/ui/components/message-scroller';
import { TooltipProvider } from '@nodus/ui/components/tooltip';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, UserRef } from '@nodus/contracts';

import { useConversationBlocks } from './conversation-blocks.js';
import { buildMessageRuns } from './message-groups.js';
import { buildSystemLogSegments } from './system-log-collapse.js';
import type { useFeedSelection } from './use-feed-selection.js';

afterEach(cleanup);

const u1: UserRef = { id: 'u1', displayName: 'Александр Климович', avatarUrl: null };
const u2: UserRef = { id: 'u2', displayName: 'Полина Винничек', avatarUrl: null };

function makeMsg(
  id: string,
  seq: number,
  author: UserRef,
  createdAt: string,
  extra?: Partial<ChatMessage>,
): ChatMessage {
  return {
    id,
    conversationId: 'c1',
    seq,
    clientMessageId: `cm-${id}`,
    author,
    text: 'Текст',
    replyToId: null,
    reply: null,
    deletedAt: null,
    pinned: false,
    forwardedFrom: null,
    threadRootId: null,
    threadRepliesCount: 0,
    reactions: [],
    attachments: [],
    editedAt: null,
    readAt: null,
    readBy: [],
    urgent: false,
    mentionedUserIds: [],
    linkPreview: null,
    createdAt,
    ...extra,
  };
}

function makeTransition(id: string, seq: number, author: UserRef, createdAt: string): ChatMessage {
  return makeMsg(id, seq, author, createdAt, {
    kind: 'task_transition',
    block: {
      kind: 'task_transition',
      taskId: '00000000-0000-4000-8000-000000000001',
      recordId: '00000000-0000-4000-8000-000000000002',
      transitionName: 'Приостановить',
      fromStageName: 'В работе',
      toStageName: 'Приостановлена',
      commentLabel: null,
      result: null,
    },
  });
}

describe('useConversationBlocks с system_pack (#1458)', () => {
  it('рендерит свёрнутую и раскрытую пачку в одном FeedBlock со стабильным ключом и разделителем', () => {
    const items = [
      makeTransition('t1', 1, u1, '2026-12-12T10:01:00Z'),
      makeTransition('t2', 2, u2, '2026-12-12T10:02:00Z'),
      makeMsg('m3', 3, u1, '2026-12-12T10:05:00Z'),
    ];
    const runs = buildMessageRuns(items, u1.id);
    const selection = {
      selectedSet: new Set<string>(),
      selectionActive: false,
      orderedIds: [],
      toggle: vi.fn(),
      getSelectedMessages: () => [],
    } as unknown as ReturnType<typeof useFeedSelection>;
    const onToggle = vi.fn();
    const emptySet = new Set<string>();

    const collapsedSegments = buildSystemLogSegments(items, {
      meId: u1.id,
      firstUnreadId: 't2',
      expandedIds: emptySet,
      collapsedIds: emptySet,
    });
    const expandedSegments = buildSystemLogSegments(items, {
      meId: u1.id,
      firstUnreadId: 't2',
      expandedIds: new Set(['t1']),
      collapsedIds: emptySet,
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrap = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>{children}</TooltipProvider>
      </QueryClientProvider>
    );

    const { result, rerender } = renderHook(
      ({ segments }) =>
        useConversationBlocks({
          runs,
          segments,
          onToggleSystemPack: onToggle,
          showAuthor: true,
          firstUnreadId: 't2',
          selection,
          conversationId: 'c1',
          scope: 'chat:c1',
        }),
      { initialProps: { segments: collapsedSegments }, wrapper: wrap },
    );

    const collapsedPackBlock = result.current.find((b) => b.key === 'syspack:t1');
    expect(collapsedPackBlock).toBeTruthy();

    const renderInScroller = (node: React.ReactNode) =>
      render(
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <MessageScrollerProvider>
              <MessageScroller>{node}</MessageScroller>
            </MessageScrollerProvider>
          </TooltipProvider>
        </QueryClientProvider>,
      );

    const firstView = renderInScroller(collapsedPackBlock?.node);
    fireEvent.click(screen.getByRole('button'));
    expect(onToggle).toHaveBeenCalledWith('t1');

    firstView.unmount();
    rerender({ segments: expandedSegments });
    const expandedPackBlock = result.current.find((b) => b.key === 'syspack:t1');
    expect(expandedPackBlock).toBeTruthy();
    expect(expandedPackBlock?.messageIds).toEqual(['t1', 't2']);

    renderInScroller(expandedPackBlock?.node);
    expect(screen.getAllByText('Приостановить')).toHaveLength(2);
    // В раскрытой пачке разделитель непрочитанных рендерит DayChip, а не пустой слот.
    expect(screen.getByText(/Непрочитанные/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Свернуть/ }));
    expect(onToggle).toHaveBeenCalledTimes(2);
  });

  it('многодневная пачка не вставляет DayChip внутри и не сдвигает DayChip следующего сообщения при раскрытии', () => {
    const items = [
      makeTransition('t1', 1, u1, '2026-12-09T10:00:00Z'),
      makeTransition('t2', 2, u2, '2026-12-11T10:00:00Z'),
      makeMsg('m3', 3, u1, '2026-12-11T18:00:00Z'),
    ];
    const runs = buildMessageRuns(items, u1.id);
    const selection = {
      selectedSet: new Set<string>(),
      selectionActive: false,
      orderedIds: [],
      toggle: vi.fn(),
      getSelectedMessages: () => [],
    } as unknown as ReturnType<typeof useFeedSelection>;
    const emptySet = new Set<string>();
    const collapsedSegments = buildSystemLogSegments(items, {
      meId: u1.id,
      firstUnreadId: null,
      expandedIds: emptySet,
      collapsedIds: emptySet,
    });
    const expandedSegments = buildSystemLogSegments(items, {
      meId: u1.id,
      firstUnreadId: null,
      expandedIds: new Set(['t1']),
      collapsedIds: emptySet,
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrap = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>{children}</TooltipProvider>
      </QueryClientProvider>
    );

    const { result, rerender } = renderHook(
      ({ segments }) =>
        useConversationBlocks({
          runs,
          segments,
          showAuthor: true,
          firstUnreadId: null,
          selection,
          conversationId: 'c1',
          scope: 'chat:c1',
        }),
      { initialProps: { segments: collapsedSegments }, wrapper: wrap },
    );
    const dayKeysCollapsed = result.current
      .filter((b) => b.key.startsWith('day:'))
      .map((b) => b.key);
    expect(dayKeysCollapsed).toEqual(['day:u1:cm-t1', 'day:u1:cm-m3']);

    rerender({ segments: expandedSegments });
    const dayKeysExpanded = result.current
      .filter((b) => b.key.startsWith('day:'))
      .map((b) => b.key);
    expect(dayKeysExpanded).toEqual(['day:u1:cm-t1', 'day:u1:cm-m3']);
  });
});
