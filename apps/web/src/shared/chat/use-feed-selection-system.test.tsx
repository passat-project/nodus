// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';

import { useSelectionStore } from './selection-store.js';
import { selectionComposerProps, useFeedSelection } from './use-feed-selection.js';

afterEach(() => {
  cleanup();
  useSelectionStore.getState().exit();
});

function msg(id: string, kind: ChatMessage['kind'] = 'text'): ChatMessage {
  return {
    id,
    conversationId: 'c1',
    seq: 1,
    clientMessageId: `cm-${id}`,
    author: { id: 'u1', displayName: 'Иван', avatarUrl: null },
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
    kind,
    block: null,
    createdAt: '2026-12-12T10:00:00Z',
  };
}

describe('useFeedSelection исключает системные логи (#733)', () => {
  it('не включает kind=system и служебные блоки в orderedIds и Shift-диапазон', () => {
    const items = [
      msg('m1', 'text'),
      msg('s1', 'system'),
      msg('s2', 'task_transition'),
      msg('m2', 'text'),
    ];
    const { result } = renderHook(() => useFeedSelection('c1', items, 'u1'));
    expect(result.current.orderedIds).toEqual(['cm-m1', 'cm-m2']);

    act(() => {
      result.current.toggle('cm-m1', false);
      result.current.toggle('cm-m2', true);
    });
    expect([...result.current.selectedSet]).toEqual(['cm-m1', 'cm-m2']);
    const composer = selectionComposerProps('c1', result.current);
    expect(composer?.ids).toEqual(['m1', 'm2']);
    expect(composer?.forwardable).toBe(true);
    expect(composer?.favoritesEnabled).toBe(true);
  });
});
