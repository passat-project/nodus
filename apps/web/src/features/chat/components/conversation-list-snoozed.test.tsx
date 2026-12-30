// @vitest-environment jsdom
import { cleanup, render, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EMPTY_UNREAD_BUCKETS, ui, type ConversationListItem } from '@nodus/contracts';
import { createElement, type ReactNode } from 'react';

import { useAuthStore } from '../../../shared/auth-store.js';
import { ConversationList } from './conversation-list.js';

const ME = '00000000-0000-4000-8000-000000000001';

function row(overrides: Partial<ConversationListItem> = {}): ConversationListItem {
  return {
    id: 'snoozed-unread',
    type: 'direct',
    title: 'snoozed-unread',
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
    project: null,
    task: null,
    letter: null,
    membersPreview: [],
    membersCount: 2,
    lastMessage: null,
    lastActivityAt: null,
    unreadCount: 0,
    unread: EMPTY_UNREAD_BUCKETS,
    myLastReadSeq: 0,
    pinned: false,
    muted: false,
    snoozed: true,
    ...overrides,
  };
}

function renderList(conversations: ConversationListItem[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  return render(
    <ConversationList conversations={conversations} isLoading={false} onSelect={() => {}} />,
    { wrapper },
  );
}

beforeEach(() => {
  useAuthStore.setState({
    user: { id: ME, displayName: 'Я', email: 'me@nodus.by', permissions: [] },
  });
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({ user: null });
});

describe('ConversationList — отметка «Посмотреть позже» (#1960)', () => {
  it('часы заметные (warning, крупнее) с подсказкой, а счётчик непрочитанных не скрывается', () => {
    const { container } = renderList([
      row({
        unreadCount: 2,
        unread: { urgent: 0, important: 2, normal: 0, quiet: 0 },
      }),
    ]);
    const clock = container.querySelector('svg[aria-label="Посмотреть позже"]');
    expect(clock).not.toBeNull();
    expect(clock?.getAttribute('class')).toContain('text-warning');
    expect(clock?.getAttribute('class')).toContain('size-[0.8rem]');
    expect(clock?.querySelector('title')?.textContent).toBe(ui.chat.convMenuViewLater);
    expect(within(container).getByText('2')).toBeTruthy();
  });
});
