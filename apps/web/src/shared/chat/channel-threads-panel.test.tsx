// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChannelThreadItem, Paginated } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { api } from '../api-client.js';
import { useAuthStore } from '../auth-store.js';
import { ChannelThreadsPanel } from './channel-threads-panel.js';

vi.mock('../api-client.js', () => ({
  api: vi.fn(),
}));

const apiMock = vi.mocked(api);

afterEach(() => {
  cleanup();
  apiMock.mockReset();
  useAuthStore.setState({ user: null });
});

function makeItem(over: Partial<ChannelThreadItem> = {}): ChannelThreadItem {
  return {
    threadRootId: 'root-1',
    rootSeq: 10,
    rootAuthor: { id: 'u2', displayName: 'Петров Иван Сергеевич', avatarUrl: null },
    rootText: 'График отпусков на лето',
    rootTextFormat: 'markdown',
    rootDeleted: false,
    rootAttachmentKind: null,
    rootCreatedAt: '2026-12-10T09:00:00.000Z',
    repliesCount: 6,
    unreadCount: 2,
    watching: true,
    lastReply: {
      id: 'reply-1',
      seq: 42,
      author: { id: 'u1', displayName: 'Климович Александр', avatarUrl: null },
      text: 'Ок, перенесу на июль',
      textFormat: 'markdown',
      attachmentKind: null,
      createdAt: '2026-12-28T11:00:00.000Z',
    },
    lastActivityAt: '2026-12-28T11:00:00.000Z',
    ...over,
  };
}

function renderPanel(props: {
  conversationId?: string;
  active?: boolean;
  onSelectThread?: (rootId: string) => void;
}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onSelectThread = props.onSelectThread ?? vi.fn();
  const res = render(
    <QueryClientProvider client={qc}>
      <ChannelThreadsPanel
        conversationId={props.conversationId ?? 'conv-1'}
        active={props.active ?? true}
        onSelectThread={onSelectThread}
      />
    </QueryClientProvider>,
  );
  return { ...res, onSelectThread };
}

describe('ChannelThreadsPanel (#1955)', () => {
  it('показывает «Отслеживаю» обсуждения, переключает на «Все» и открывает тред по клику', async () => {
    useAuthStore.setState({
      user: { id: 'u1', displayName: 'Климович Александр', permissions: [] } as never,
    });
    apiMock.mockImplementation(async (url: string) => {
      if (url.includes('scope=all')) {
        return {
          items: [
            makeItem({
              threadRootId: 'root-2',
              rootText: 'Новая парковка',
              repliesCount: 12,
              unreadCount: 0,
              watching: false,
              lastReply: {
                id: 'reply-2',
                seq: 55,
                author: { id: 'u2', displayName: 'Петров Иван Сергеевич', avatarUrl: null },
                text: 'Места на 2 этаже',
                textFormat: 'plain',
                attachmentKind: null,
                createdAt: '2026-12-28T12:00:00.000Z',
              },
              lastActivityAt: '2026-12-28T12:00:00.000Z',
            }),
          ],
          nextCursor: null,
        } satisfies Paginated<ChannelThreadItem>;
      }
      return {
        items: [makeItem()],
        nextCursor: null,
      } satisfies Paginated<ChannelThreadItem>;
    });

    const { onSelectThread } = renderPanel({});

    await waitFor(() => expect(screen.getByText('График отпусков на лето')).toBeTruthy());
    expect(screen.getByText(/Ок, перенесу на июль/)).toBeTruthy();
    expect(screen.getByText(`${ui.chat.readByYou}:`)).toBeTruthy();

    fireEvent.click(screen.getByText('График отпусков на лето'));
    expect(onSelectThread).toHaveBeenCalledWith('root-1');

    fireEvent.click(screen.getByRole('tab', { name: ui.chat.threadsTabAll }));
    await waitFor(() => expect(screen.getByText('Новая парковка')).toBeTruthy());
    expect(screen.getByText(/Петров Иван:/)).toBeTruthy();
    expect(screen.getByText(/Места на 2 этаже/)).toBeTruthy();
  });

  it('показывает пустое состояние, когда обсуждений нет', async () => {
    apiMock.mockResolvedValue({ items: [], nextCursor: null });
    renderPanel({});
    await waitFor(() => expect(screen.getByText(ui.chat.threadsEmptyMine)).toBeTruthy());
  });

  it('показывает состояние ошибки с кнопкой «Повторить» и перезапрашивает данные при клике', async () => {
    apiMock
      .mockRejectedValueOnce(new Error('500'))
      .mockResolvedValueOnce({ items: [makeItem()], nextCursor: null });
    renderPanel({});
    await waitFor(() => expect(screen.getByText(ui.common.loadError)).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: ui.common.retry }));
    await waitFor(() => expect(screen.getByText('График отпусков на лето')).toBeTruthy());
  });
});
