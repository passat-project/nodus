// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationListItem } from '@nodus/contracts';
import { EMPTY_UNREAD_BUCKETS, ui } from '@nodus/contracts';

vi.mock('./conversation-menu.js', () => ({
  ConversationMenu: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../shared/absences/absence-badge.js', () => ({
  AbsenceBadge: () => null,
}));

import { ConversationList } from './conversation-list.js';

afterEach(cleanup);

function makeConv(overrides: Partial<ConversationListItem> = {}): ConversationListItem {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    type: 'group',
    title: 'Общий чат',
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
    visibility: 'closed',
    description: null,
    project: null,
    task: null,
    letter: null,
    membersPreview: [],
    membersCount: 3,
    lastMessage: null,
    lastActivityAt: '2026-12-01T10:00:00.000Z',
    unreadCount: 0,
    unread: EMPTY_UNREAD_BUCKETS,
    myLastReadSeq: 0,
    pinned: false,
    muted: false,
    snoozed: false,
    ...overrides,
  };
}

describe('ConversationList — разделение поиска на прямые совпадения и общие беседы (#1196)', () => {
  it('показывает прямые совпадения сверху и блок «Участвует в беседах» снизу, даже если общий канал закреплён', () => {
    const directChat = makeConv({
      id: '00000000-0000-4000-8000-000000000010',
      type: 'direct',
      title: null,
      membersPreview: [
        {
          id: '00000000-0000-4000-8000-0000000000a1',
          displayName: 'Иван Петров',
          avatarUrl: null,
        },
      ],
      lastActivityAt: '2026-11-01T10:00:00.000Z',
      searchMatch: 'direct',
    });
    const pinnedGroupByMember = makeConv({
      id: '00000000-0000-4000-8000-000000000011',
      type: 'project_channel',
      title: 'Проектный канал ЖК Восток',
      pinned: true,
      lastActivityAt: '2026-12-02T12:00:00.000Z',
      searchMatch: 'member',
    });

    const { container } = render(
      <ConversationList
        conversations={[pinnedGroupByMember, directChat]}
        isLoading={false}
        onSelect={vi.fn()}
      />,
    );

    const section = container.querySelector('[data-slot="member-chats-section"]');
    expect(section?.textContent).toBe(ui.chat.searchMemberChatsSection);

    const rows = Array.from(container.querySelectorAll('[data-row]'));
    expect(rows).toHaveLength(2);
    // Личный чат с сотрудником строго выше закреплённого общего канала.
    expect(rows[0]?.textContent).toContain('Иван Петров');
    expect(rows[1]?.textContent).toContain('Проектный канал ЖК Восток');
  });

  it('не показывает секцию «Участвует в беседах», когда все совпадения прямые', () => {
    const channelByTitle = makeConv({
      id: '00000000-0000-4000-8000-000000000020',
      type: 'project_channel',
      title: 'Новости компании',
      searchMatch: 'direct',
    });

    const { container } = render(
      <ConversationList conversations={[channelByTitle]} isLoading={false} onSelect={vi.fn()} />,
    );

    expect(container.querySelector('[data-slot="member-chats-section"]')).toBeNull();
    expect(screen.getByText('Новости компании')).not.toBeNull();
  });
});
