// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@nodus/ui/components/tooltip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationListItem } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { api } from '../api-client.js';
import { chatKeys } from './chat-keys.js';
import { ConversationPane } from './conversation-pane.js';

const captured = vi.hoisted(() => ({ pollEnabled: undefined as boolean | undefined }));

vi.mock('./chat-composer.js', () => ({
  ChatComposer: (props: { pollEnabled?: boolean }) => {
    captured.pollEnabled = props.pollEnabled;
    return <div data-testid="composer-stub" />;
  },
}));

vi.mock('../api-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api-client.js')>()),
  api: vi.fn(),
}));

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
vi.stubGlobal('ResizeObserver', ResizeObserverStub);

const CONV = '55555555-5555-4555-8555-555555555555';
const ME = 'me-1';

function conversation(type: ConversationListItem['type']): ConversationListItem {
  return {
    id: CONV,
    type,
    title: 'Беседа',
    avatarUrl: null,
    myRole: 'member',
    permissions: {},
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
    myLastReadSeq: 0,
    pinned: false,
    muted: false,
    snoozed: false,
  } as unknown as ConversationListItem;
}

beforeEach(() => {
  captured.pollEnabled = undefined;
  vi.mocked(api).mockReset();
  vi.mocked(api).mockImplementation(async () => ({ items: [], nextCursor: null }));
  useAuthStore.setState({
    status: 'authenticated',
    accessToken: 'test',
    user: { id: ME, email: 'me@nodus.by', displayName: 'Я Сам', permissions: [] },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderPane(type?: ConversationListItem['type']): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(chatKeys.messages(CONV), { items: [], nextCursor: null });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ConversationPane
          conversationId={CONV}
          conversation={type ? conversation(type) : undefined}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe('ConversationPane — доступность опроса (#1793)', () => {
  it('в личной переписке ChatComposer получает pollEnabled=false', async () => {
    renderPane('direct');
    await waitFor(() => expect(captured.pollEnabled).toBe(false));
  });

  it('без метаданных беседы ChatComposer получает pollEnabled=false (fail-closed для direct)', async () => {
    vi.mocked(api).mockImplementation((path: string) => {
      if (path === `/chat/conversations/${CONV}`) {
        return Promise.reject(new Error('not loaded'));
      }
      return Promise.resolve({ items: [], nextCursor: null });
    });
    renderPane(undefined);
    await waitFor(() => expect(captured.pollEnabled).toBe(false));
  });

  it('в группе ChatComposer получает pollEnabled=true', async () => {
    renderPane('group');
    await waitFor(() => expect(captured.pollEnabled).toBe(true));
  });
});
