// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationListItem, EntityBacklinkItem } from '@nodus/contracts';

const h = vi.hoisted(() => ({
  api: vi.fn(),
  stageConv: vi.fn(),
  stageThread: vi.fn(),
  replaceTop: vi.fn(() => false),
  openCard: vi.fn(),
  jumpRequest: vi.fn(),
}));

vi.mock('../api-client.js', () => ({ api: h.api }));
vi.mock('../modules-store.js', () => ({ useModuleEnabled: () => true }));
vi.mock('../lib/card-bridge.js', () => ({
  openCardViaBridge: h.openCard,
  replaceTopMessengerCard: h.replaceTop,
}));
vi.mock('./messenger-nav.js', () => ({
  stageMessengerConversation: h.stageConv,
  stageMessengerThread: h.stageThread,
}));
vi.mock('./jump-store.js', () => ({
  useJumpStore: { getState: () => ({ request: h.jumpRequest }) },
}));
vi.mock('./message-text.js', () => ({
  InlineEntityText: ({ text }: { text: string }) => <span>{text}</span>,
}));
vi.mock('../views/use-infinite-sentinel.js', () => ({
  useInfiniteSentinel: vi.fn(),
}));

import {
  backlinkTargetFromConversation,
  backlinksKeys,
  useEntityBacklinksCount,
} from './backlinks-api.js';
import { BacklinksWindow } from './backlinks-window.js';

const TASK_ID = '11111111-1111-4111-8111-111111111111';
const LETTER_ID = '22222222-2222-4222-8222-222222222222';
const PROJ_ID = '33333333-3333-4333-8333-333333333333';
const NODE_ID = '44444444-4444-4444-8444-444444444444';

function withQueryClient(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{ui}</QueryClientProvider>;
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(cleanup);

describe('backlinks-api и BacklinksWindow (#1395)', () => {
  it('backlinkTargetFromConversation определяет цель для task/letter/project/project_node и null для direct/group', () => {
    expect(backlinkTargetFromConversation(null)).toBeNull();
    expect(
      backlinkTargetFromConversation({
        type: 'task',
        task: { id: TASK_ID },
      } as unknown as ConversationListItem),
    ).toEqual({ kind: 'task', id: TASK_ID });
    expect(
      backlinkTargetFromConversation({
        type: 'letter',
        letter: { id: LETTER_ID },
      } as unknown as ConversationListItem),
    ).toEqual({ kind: 'letter', id: LETTER_ID });
    expect(
      backlinkTargetFromConversation({
        type: 'project_channel',
        project: { id: PROJ_ID },
      } as unknown as ConversationListItem),
    ).toEqual({ kind: 'project', id: PROJ_ID });
    expect(
      backlinkTargetFromConversation({
        type: 'project_node',
        node: { id: NODE_ID },
      } as unknown as ConversationListItem),
    ).toEqual({ kind: 'project_node', id: NODE_ID });
    expect(
      backlinkTargetFromConversation({ type: 'direct' } as unknown as ConversationListItem),
    ).toBeNull();
    expect(backlinksKeys.target('task', TASK_ID)).toEqual(['chat', 'backlinks', 'task', TASK_ID]);
  });

  it('useEntityBacklinksCount запрашивает /chat/backlinks/count и рендерит число', async () => {
    h.api.mockResolvedValueOnce({ count: 5 });
    function Probe() {
      const q = useEntityBacklinksCount({ kind: 'task', id: TASK_ID });
      return <span>count:{q.data?.count ?? 0}</span>;
    }
    render(withQueryClient(<Probe />));
    await waitFor(() => expect(screen.getByText('count:5')).toBeTruthy());
    expect(h.api).toHaveBeenCalledWith(
      expect.stringContaining(`/chat/backlinks/count?entityKind=task&entityId=${TASK_ID}`),
    );
  });

  it('BacklinksWindow отображает пустое состояние, список с группировкой по дням, прыжок и закрытие по Escape', async () => {
    const items: EntityBacklinkItem[] = [
      {
        id: 'bl-1',
        messageId: 'm-1',
        conversationId: 'c-1',
        conversationType: 'group',
        conversationTitle: 'Рабочая группа',
        projectName: 'ЖК Парк',
        threadRootId: 'root-1',
        author: { id: 'u-1', displayName: 'Иванов Иван', avatarUrl: null },
        snippet: 'Обсудили задачу по кровле',
        source: 'manual',
        createdAt: '2026-12-11T10:15:00.000Z',
      },
      {
        id: 'bl-2',
        messageId: 'm-2',
        conversationId: 'c-2',
        conversationType: 'project_channel',
        conversationTitle: 'Канал ЖК',
        projectName: null,
        threadRootId: null,
        author: { id: 'u-2', displayName: 'Петров Пётр', avatarUrl: null },
        snippet: 'Второе упоминание в тот же день',
        source: 'manual',
        createdAt: '2026-12-11T09:00:00.000Z',
      },
    ];
    h.api.mockResolvedValueOnce({ items, nextCursor: null });

    const onClose = vi.fn();
    render(
      withQueryClient(
        <BacklinksWindow target={{ kind: 'task', id: TASK_ID }} open onClose={onClose} />,
      ),
    );

    await waitFor(() => expect(screen.getByText('Рабочая группа')).toBeTruthy());
    expect(screen.getByText('ЖК Парк')).toBeTruthy();
    expect(screen.getByText('Обсудили задачу по кровле')).toBeTruthy();
    expect(screen.getByText('Второе упоминание в тот же день')).toBeTruthy();

    fireEvent.click(screen.getByText('Рабочая группа').closest('button')!);
    expect(h.stageConv).toHaveBeenCalledWith('c-1');
    expect(h.jumpRequest).toHaveBeenCalledWith('c-1', 'm-1', 'root-1');
    expect(h.stageThread).toHaveBeenCalledWith('c-1', 'root-1');
    expect(h.openCard).toHaveBeenCalledWith({ kind: 'messenger', id: 'c-1' });

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('BacklinksWindow показывает пустое состояние при 0 записях', async () => {
    h.api.mockResolvedValueOnce({ items: [], nextCursor: null });
    render(
      withQueryClient(
        <BacklinksWindow target={{ kind: 'project', id: PROJ_ID }} open onClose={vi.fn()} />,
      ),
    );
    await waitFor(() => expect(screen.getByText(/На этот объект пока нет ссылок/i)).toBeTruthy());
  });
});
