// @vitest-environment jsdom
import { cleanup, fireEvent, render, renderHook, screen, act } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, UserRef } from '@nodus/contracts';

import { useJumpStore } from './jump-store.js';
import {
  buildSystemLogSegments,
  isSystemLogKind,
  isSystemLogMessage,
  SystemLogCollapseRow,
  useSystemLogCollapse,
} from './system-log-collapse.js';

afterEach(() => {
  cleanup();
  useJumpStore.setState({ target: null });
});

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

  it('склеивает логи разных дней в одну пачку и не сворачивает одиночный лог', () => {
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
    expect(segments[0]?.kind).toBe('system_pack');
    if (segments[0]?.kind === 'system_pack') {
      expect(segments[0].collapsed).toBe(true);
      expect(segments[0].count).toBe(2);
      expect(segments[0].spansMultipleDays).toBe(true);
    }

    // Одиночный лог не сворачивается.
    const single = buildSystemLogSegments(
      [makeTransition('t1', 1, u1, '2026-12-11T10:01:00Z'), items[2]!],
      { meId: u1.id, firstUnreadId: null, expandedIds: emptySet, collapsedIds: emptySet },
    );
    expect(single.every((s) => s.kind === 'run')).toBe(true);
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

  it('закреплённый или удалённый системный лог от meId не сворачивает предшествующую пачку', () => {
    const t1 = makeTransition('t1', 1, u2, '2026-12-12T10:01:00Z');
    const t2 = makeTransition('t2', 2, u2, '2026-12-12T10:02:00Z');
    const myPinnedLog = { ...makeTransition('t3', 3, u1, '2026-12-12T10:03:00Z'), pinned: true };
    const myDeletedLog = {
      ...makeTransition('t4', 4, u1, '2026-12-12T10:04:00Z'),
      deletedAt: '2026-12-12T10:05:00Z',
    };
    expect(isSystemLogKind(myPinnedLog)).toBe(true);

    const segments = buildSystemLogSegments([t1, t2, myPinnedLog, myDeletedLog], {
      meId: u1.id,
      firstUnreadId: null,
      expandedIds: emptySet,
      collapsedIds: emptySet,
    });
    expect(segments[0]?.kind).toBe('system_pack');
    if (segments[0]?.kind === 'system_pack') {
      expect(segments[0].collapsed).toBe(false);
    }
  });
});

describe('useSystemLogCollapse (#1458)', () => {
  it('автоматически раскрывает свёрнутую пачку при прыжке useJumpStore и держит открытой после consume', () => {
    const items = [
      makeTransition('t1', 1, u1, '2026-12-12T10:01:00Z'),
      makeTransition('t2', 2, u2, '2026-12-12T10:02:00Z'),
      makeMessage('m3', 3, u1, '2026-12-12T10:05:00Z'),
    ];
    const { result } = renderHook(() =>
      useSystemLogCollapse({ conversationId: 'c1', items, meId: u1.id, firstUnreadId: null }),
    );
    expect(
      result.current.segments[0]?.kind === 'system_pack' && result.current.segments[0].collapsed,
    ).toBe(true);

    // Запрашиваем прыжок к t2 внутри свёрнутой пачки.
    act(() => {
      useJumpStore.getState().request('c1', 't2', null);
    });
    expect(
      result.current.segments[0]?.kind === 'system_pack' && result.current.segments[0].collapsed,
    ).toBe(false);

    // Имитируем consume() от JumpResponder — пачка остаётся раскрытой.
    const nonce = useJumpStore.getState().target?.nonce;
    act(() => {
      if (nonce !== undefined) useJumpStore.getState().consume(nonce);
    });
    expect(
      result.current.segments[0]?.kind === 'system_pack' && result.current.segments[0].collapsed,
    ).toBe(false);
  });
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
