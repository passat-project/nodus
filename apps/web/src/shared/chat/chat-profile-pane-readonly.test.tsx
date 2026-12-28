// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationListItem } from '@nodus/contracts';

import { ChatProfilePane } from './chat-profile-pane.js';

vi.mock('./chat-queries.js', () => ({
  useConversations: () => ({ data: { items: [] } }),
}));

vi.mock('./vault-api.js', () => ({
  useConversationVaultCounts: () => ({ data: null }),
}));

vi.mock('./backlinks-api.js', () => ({
  backlinkTargetFromConversation: () => null,
  useEntityBacklinksCount: () => ({ data: { count: 0 } }),
}));

vi.mock('./conversation-actions.js', () => ({
  useUpdateConversation: () => ({ mutate: vi.fn() }),
}));

vi.mock('./conversation-subtitle.js', () => ({
  useConversationSubtitle: () => 'Задача',
}));

const BASE_CONV = {
  id: 'conv-task-1',
  type: 'task',
  title: 'Чужая задача',
  avatarUrl: null,
  myRole: 'member',
  muted: false,
  pinned: false,
  hidden: false,
  unreadCount: 0,
  myLastReadSeq: 0,
  membersCount: 3,
  lastMessage: null,
  members: [],
  permissions: {
    changeInfo: 'admin',
    addMembers: 'member',
    removeMembers: 'admin',
    post: 'member',
    manageSettings: 'owner',
  },
  updatedAt: '2026-12-27T10:00:00.000Z',
} as unknown as ConversationListItem;

/** Unit-тест скрытия кнопки «Звук» в панели профиля read-only беседы (#1916, W1-09-3). */
describe('ChatProfilePane — readOnly скрывает переключатель «Звук» (#1916)', () => {
  afterEach(cleanup);
  const renderPane = (conversation: ConversationListItem) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <ChatProfilePane conversationId={conversation.id} conversation={conversation} />
      </QueryClientProvider>,
    );
  };

  it('не показывает кнопку «Звук», когда conversation.readOnly === true', () => {
    renderPane({ ...BASE_CONV, readOnly: true });
    expect(screen.queryByRole('button', { name: /Звук/i })).toBeNull();
    expect(screen.getByRole('button', { name: /Копировать ссылку/i })).toBeTruthy();
  });

  it('показывает кнопку «Звук» для обычного участника (readOnly отсутствует)', () => {
    renderPane(BASE_CONV);
    expect(screen.getByRole('button', { name: /Звук/i })).toBeTruthy();
  });
});
