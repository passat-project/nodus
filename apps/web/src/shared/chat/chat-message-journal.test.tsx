// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@nodus/ui/components/tooltip';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';

import { ChatMessageItem } from './chat-message.js';

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const renderMessage = (node: React.ReactElement) =>
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>{node}</TooltipProvider>
    </QueryClientProvider>,
  );

afterEach(cleanup);

const base: ChatMessage = {
  id: 'm1',
  conversationId: 'conv-1',
  seq: 1,
  clientMessageId: 'client-1',
  author: { id: 'a', displayName: 'Иван Петров', avatarUrl: null },
  text: '',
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
  createdAt: '2026-09-24T09:00:00Z',
};

/** Служебные строки журнала (#1446, #1458, #733) рисуются без аватара на всю
 *  ширину ленты с инлайн-именем автора в начале строки и временем справа. */
describe('ChatMessageItem — служебные строки журнала (#1446, #1458, #733)', () => {
  it('блок перехода задачи рисуется тонкой строкой с инлайн-именем автора и временем', () => {
    const { container } = renderMessage(
      <ChatMessageItem
        message={{
          ...base,
          kind: 'task_transition',
          block: {
            kind: 'task_transition',
            taskId: '00000000-0000-4000-8000-000000000001',
            recordId: '00000000-0000-4000-8000-000000000002',
            transitionName: 'Завершить',
            fromStageName: 'В работе',
            toStageName: 'Завершена',
            commentLabel: null,
            result: null,
          },
        }}
        mine={false}
        showName
      />,
    );
    const row = screen.getByText('Завершить').closest('p');
    expect(row?.textContent).toContain('Иван Петров');
    expect(container.querySelector('button')).toBeNull();
    const time = row?.querySelector('time');
    expect(time).toBeTruthy();
    expect(time?.getAttribute('title')).toContain('Иван Петров');
  });

  it('блок отметки сбора рисуется тонкой строкой с инлайн-именем автора и временем', () => {
    const { container } = renderMessage(
      <ChatMessageItem
        message={{
          ...base,
          kind: 'task_press',
          block: {
            kind: 'task_press',
            taskId: '00000000-0000-4000-8000-000000000001',
            transitionName: 'Завершить',
            state: 'pressed',
            fileCount: null,
            returnCount: null,
          },
        }}
        mine={false}
        showName
      />,
    );
    const row = screen.getByText('Завершить').closest('p');
    expect(row?.textContent).toContain('Иван Петров');
    expect(container.querySelector('button')).toBeNull();
    const time = row?.querySelector('time');
    expect(time).toBeTruthy();
    expect(time?.getAttribute('title')).toContain('Иван Петров');
  });
});
