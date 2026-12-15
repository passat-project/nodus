// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { EMPTY_UNREAD_BUCKETS, ui, type ConversationListItem } from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  openCard: vi.fn(),
  updateMutate: vi.fn(),
}));

vi.mock('../../../../app/shell/use-card-stack.js', () => ({ useOpenCard: () => h.openCard }));
vi.mock('../../../../shared/auth-store.js', () => ({
  useAuthStore: (selector: (s: { user?: { id: string } }) => unknown) =>
    selector({ user: { id: 'u-1' } }),
}));
vi.mock('../../../../shared/chat/conversation-actions.js', () => ({
  useUpdateConversation: () => ({ mutate: h.updateMutate, isPending: false }),
}));
vi.mock('../../../../shared/chat/conversation-pane.js', () => ({
  ConversationPane: ({ conversationId }: { conversationId: string }) => (
    <div data-testid="discussion-pane-body">{conversationId}</div>
  ),
}));

import { ProjectEntityDiscussionPane } from './project-entity-discussion-pane.js';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const baseConv = (overrides: Partial<ConversationListItem> = {}): ConversationListItem =>
  ({
    id: 'conv-1',
    type: 'task',
    title: null,
    avatarUrl: null,
    myRole: 'member',
    permissions: {
      changeInfo: 'admin',
      addMembers: 'member',
      removeMembers: 'admin',
      post: 'member',
      manageSettings: 'owner',
    },
    draft: null,
    visibility: null,
    description: null,
    project: { id: 'proj-1', name: 'Проект', code: 'П-1', color: 'blue' },
    task: { id: 'task-1', number: 15, title: 'Проверить узел' },
    letter: null,
    membersPreview: [],
    membersCount: 1,
    lastMessage: null,
    lastActivityAt: null,
    unreadCount: 0,
    unread: EMPTY_UNREAD_BUCKETS,
    myLastReadSeq: 0,
    pinned: false,
    muted: false,
    snoozed: false,
    ...overrides,
  }) as ConversationListItem;

describe('ProjectEntityDiscussionPane (#1585)', () => {
  it('показывает колокольчик и кнопку «Открыть задачу» для задачи внутри проекта', () => {
    render(
      <ProjectEntityDiscussionPane
        conversation={baseConv()}
        kind="task"
        drill={false}
        onClose={vi.fn()}
      />,
    );

    expect(
      screen.getByRole('button', { name: ui.chat.projectSpace.muteConversationHint }),
    ).toBeTruthy();
    const openBtn = screen.getByRole('button', { name: ui.chat.openTask });
    fireEvent.click(openBtn);
    expect(h.openCard).toHaveBeenCalledWith({ kind: 'task', id: 'task-1' });
  });

  it('показывает кнопку «Открыть задачу» и для задачи «Без проекта» (project: null)', () => {
    render(
      <ProjectEntityDiscussionPane
        conversation={baseConv({
          project: null,
          id: 'conv-np',
          task: { id: 'task-np', number: 7, title: 'Внепроектная' },
        })}
        kind="task"
        drill={false}
        onClose={vi.fn()}
      />,
    );

    expect(
      screen.getByRole('button', { name: ui.chat.projectSpace.muteConversationHint }),
    ).toBeTruthy();
    const openBtn = screen.getByRole('button', { name: ui.chat.openTask });
    fireEvent.click(openBtn);
    expect(h.openCard).toHaveBeenCalledWith({ kind: 'task', id: 'task-np' });
  });

  it('скрывает кнопку перехода при task === null, оставляя колокольчик', () => {
    render(
      <ProjectEntityDiscussionPane
        conversation={baseConv({ project: null, task: null, title: 'Осиротевшая задача' })}
        kind="task"
        drill={false}
        onClose={vi.fn()}
      />,
    );

    expect(
      screen.getByRole('button', { name: ui.chat.projectSpace.muteConversationHint }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: ui.chat.openTask })).toBeNull();
  });
});
