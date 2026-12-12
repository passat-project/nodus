// @vitest-environment jsdom
import { cleanup, fireEvent, render, renderHook, screen, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MessageScroller, MessageScrollerProvider } from '@nodus/ui/components/message-scroller';
import { TooltipProvider } from '@nodus/ui/components/tooltip';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, UserRef } from '@nodus/contracts';

import { useConversationBlocks } from './conversation-blocks.js';
import {
  buildSystemLogSegments,
  isSystemLogMessage,
  SystemLogCollapseRow,
  useSystemLogCollapse,
} from './system-log-collapse.js';
import { buildMessageRuns } from './message-groups.js';
import type { useFeedSelection } from './use-feed-selection.js';

afterEach(cleanup);

function makeAuthor(id: string, name: string): UserRef {
  return { id, displayName: name, avatarUrl: null };
}

function makeMessage(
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
  return makeMessage(id, seq, author, createdAt, {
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

const u1 = makeAuthor('u1', 'Александр Климович');
const u2 = makeAuthor('u2', 'Полина Винничек');
const u3 = makeAuthor('u3', 'Артём Маторин');
const u4 = makeAuthor('u4', 'Ольга Карпович');
const u5 = makeAuthor('u5', 'Иван Петров');
const emptySet = new Set<string>();

describe('isSystemLogMessage (#1458)', () => {
  it('распознаёт все 5 системных видов и исключает обычные, удалённые и закреплённые', () => {
    const base = makeMessage('m1', 1, u1, '2026-12-12T10:00:00Z');
    expect(isSystemLogMessage(base)).toBe(false);
    expect(isSystemLogMessage({ ...base, kind: 'text' })).toBe(false);
    expect(isSystemLogMessage({ ...base, kind: 'poll' })).toBe(false);
    expect(isSystemLogMessage({ ...base, kind: 'task_transition' })).toBe(true);
    expect(isSystemLogMessage({ ...base, kind: 'letter_transition' })).toBe(true);
    expect(isSystemLogMessage({ ...base, kind: 'task_action' })).toBe(true);
    expect(isSystemLogMessage({ ...base, kind: 'task_press' })).toBe(true);
    expect(isSystemLogMessage({ ...base, kind: 'step_message' })).toBe(true);
    expect(isSystemLogMessage({ ...base, kind: 'task_transition', pinned: true })).toBe(false);
    expect(
      isSystemLogMessage({ ...base, kind: 'task_transition', deletedAt: '2026-12-12T10:05:00Z' }),
    ).toBe(false);
  });
});

describe('buildSystemLogSegments (#1458)', () => {
  it('сворачивает пачку ≥ 2 системных логов одного дня персонально после сообщения текущего пользователя', () => {
    const items = [
      makeTransition('t1', 1, u1, '2026-12-12T10:01:00Z'),
      makeTransition('t2', 2, u2, '2026-12-12T10:02:00Z'),
      makeTransition('t3', 3, u1, '2026-12-12T10:03:00Z'),
      makeMessage('m4', 4, u1, '2026-12-12T10:05:00Z'),
    ];

    // Для u1 (который написал m4 после пачки) пачка свёрнута.
    const forU1 = buildSystemLogSegments(items, {
      meId: u1.id,
      firstUnreadId: null,
      expandedIds: emptySet,
      collapsedIds: emptySet,
    });
    expect(forU1[0]?.kind).toBe('system_pack');
    if (forU1[0]?.kind === 'system_pack') {
      expect(forU1[0].collapsed).toBe(true);
      expect(forU1[0].count).toBe(3);
      // Уникальные авторы без дублей в порядке появления.
      expect(forU1[0].authors.map((a) => a.id)).toEqual([u1.id, u2.id]);
    }

    // Для u2 (который не писал после пачки) пачка развёрнута.
    const forU2 = buildSystemLogSegments(items, {
      meId: u2.id,
      firstUnreadId: null,
      expandedIds: emptySet,
      collapsedIds: emptySet,
    });
    expect(forU2[0]?.kind).toBe('system_pack');
    if (forU2[0]?.kind === 'system_pack') {
      expect(forU2[0].collapsed).toBe(false);
      expect(forU2[0].showCollapseButton).toBe(false);
      expect(forU2[0].runs.length).toBeGreaterThan(0);
    }
  });

  it('не склеивает логи разных дней и не сворачивает одиночный лог', () => {
    const items = [
      makeTransition('t1', 1, u1, '2026-12-11T10:01:00Z'),
      makeTransition('t2', 2, u2, '2026-12-12T10:02:00Z'),
      makeMessage('m3', 3, u1, '2026-12-12T10:05:00Z'),
    ];
    const segments = buildSystemLogSegments(items, {
      meId: u1.id,
      firstUnreadId: null,
      expandedIds: emptySet,
      collapsedIds: emptySet,
    });
    expect(segments.every((s) => s.kind === 'run')).toBe(true);
  });

  it('сохраняет непрочитанную пачку развёрнутой, но сворачивает её после отправки своего сообщения', () => {
    const t1 = makeTransition('t1', 1, u2, '2026-12-12T10:01:00Z');
    const t2 = makeTransition('t2', 2, u2, '2026-12-12T10:02:00Z');

    // До отправки сообщения u1: плашка непрочитанных на t2 держит пачку открытой.
    const beforeSend = buildSystemLogSegments([t1, t2], {
      meId: u1.id,
      firstUnreadId: 't2',
      expandedIds: emptySet,
      collapsedIds: emptySet,
    });
    expect(beforeSend.every((s) => s.kind === 'run')).toBe(true);

    // После отправки сообщения u1: пачка сворачивается несмотря на статичный firstUnreadId.
    const afterSend = buildSystemLogSegments(
      [t1, t2, makeMessage('m3', 3, u1, '2026-12-12T10:05:00Z')],
      {
        meId: u1.id,
        firstUnreadId: 't2',
        expandedIds: emptySet,
        collapsedIds: emptySet,
      },
    );
    expect(afterSend[0]?.kind).toBe('system_pack');
    if (afterSend[0]?.kind === 'system_pack') {
      expect(afterSend[0].collapsed).toBe(true);
    }
  });
});

describe('useSystemLogCollapse (#1458)', () => {
  it('переключает состояние пачки и сбрасывает ручные переопределения при смене беседы', () => {
    const items = [
      makeTransition('t1', 1, u1, '2026-12-12T10:01:00Z'),
      makeTransition('t2', 2, u2, '2026-12-12T10:02:00Z'),
      makeMessage('m3', 3, u1, '2026-12-12T10:05:00Z'),
    ];
    const { result, rerender } = renderHook(
      ({ conversationId }) =>
        useSystemLogCollapse({ conversationId, items, meId: u1.id, firstUnreadId: null }),
      { initialProps: { conversationId: 'c1' } },
    );

    expect(
      result.current.segments[0]?.kind === 'system_pack' && result.current.segments[0].collapsed,
    ).toBe(true);

    // Раскрываем пачку вручную.
    act(() => result.current.toggleSystemPack('t1'));
    expect(
      result.current.segments[0]?.kind === 'system_pack' && result.current.segments[0].collapsed,
    ).toBe(false);

    // Сворачиваем обратно.
    act(() => result.current.toggleSystemPack('t1'));
    expect(
      result.current.segments[0]?.kind === 'system_pack' && result.current.segments[0].collapsed,
    ).toBe(true);

    // Раскрываем и меняем беседу — состояние сбрасывается.
    act(() => result.current.toggleSystemPack('t1'));
    rerender({ conversationId: 'c2' });
    expect(
      result.current.segments[0]?.kind === 'system_pack' && result.current.segments[0].collapsed,
    ).toBe(true);
  });
});

describe('SystemLogCollapseRow (#1458)', () => {
  it('склоняет число событий и рисует стек до 4 аватарок со счётчиком +N в свёрнутом виде', () => {
    const onToggle = vi.fn();
    const { rerender } = render(
      <SystemLogCollapseRow
        count={5}
        authors={[u1, u2, u3, u4, u5]}
        collapsed
        onToggle={onToggle}
      />,
    );
    expect(screen.getByRole('button').textContent).toContain('5 системных событий');
    expect(screen.getByText('+1')).toBeTruthy();

    fireEvent.click(screen.getByRole('button'));
    expect(onToggle).toHaveBeenCalledTimes(1);

    // В раскрытом виде аватарки скрыты, текст «Свернуть (2 системных события)».
    rerender(
      <SystemLogCollapseRow count={2} authors={[u1, u2]} collapsed={false} onToggle={onToggle} />,
    );
    expect(screen.getByRole('button').textContent).toContain('Свернуть (2 системных события)');
    expect(screen.queryByText('+1')).toBeNull();
  });
});

describe('useConversationBlocks с system_pack (#1458)', () => {
  it('рендерит свёрнутую и раскрытую пачку в одном FeedBlock со стабильным ключом', () => {
    const items = [
      makeTransition('t1', 1, u1, '2026-12-12T10:01:00Z'),
      makeTransition('t2', 2, u2, '2026-12-12T10:02:00Z'),
      makeMessage('m3', 3, u1, '2026-12-12T10:05:00Z'),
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
          onToggleSystemPack: onToggle,
          showAuthor: true,
          firstUnreadId: null,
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
    fireEvent.click(screen.getByRole('button', { name: /Свернуть/ }));
    expect(onToggle).toHaveBeenCalledTimes(2);
  });
});
