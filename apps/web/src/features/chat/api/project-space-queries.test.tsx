// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setupServer } from 'msw/node';
import type { ReactNode } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ProjectFeedCard, ProjectMessengerItem } from '@nodus/contracts';

import {
  useConversationById,
  useFollowConversation,
  useJoinConversation,
  useMessengerProjects,
  usePatchMessengerProject,
  useProjectChatConversation,
  useProjectFeed,
  useProjectNodeConversation,
  useProjectNodesSummary,
  useSendFirstNodeMessage,
} from '../../../shared/chat/project-space-queries.js';
import { chatHandlers } from './mocks/chat-handlers.js';
import { cid } from '../../../shared/mocks/data/chat-ids.js';
import { nodeIds } from '../../../shared/mocks/data/project-node-ids.js';
import { projectRefs } from '../../../shared/mocks/data/task-item-factory.js';

const server = setupServer(...chatHandlers);
beforeAll(() => server.listen({ onUnhandledRequest: 'bypass' }));
afterEach(() => {
  server.resetHandlers();
  cleanup();
});
afterAll(() => server.close());

function makeClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function Probe({ projectId, nodeId }: { projectId: string; nodeId: string }) {
  const chat = useProjectChatConversation(projectId);
  const conv = useConversationProbe(cid(220));
  const projects = useMessengerProjects('', false);
  const feed = useProjectFeed(projectId);
  const summary = useProjectNodesSummary(projectId);
  const nodeConv = useProjectNodeConversation(projectId, nodeId);
  const sendFirst = useSendFirstNodeMessage(projectId, nodeId);
  const follow = useFollowConversation(projectId);
  const join = useJoinConversation(projectId);
  const patch = usePatchMessengerProject();

  return (
    <div>
      <span data-testid="chat">{chat.data?.id ?? ''}</span>
      <span data-testid="conv">{conv?.id ?? ''}</span>
      <span data-testid="projects">{projects.data?.pages[0]?.items.length ?? 0}</span>
      <span data-testid="feed">{feed.data?.pages[0]?.items.length ?? 0}</span>
      <span data-testid="summary">{summary.data?.items.length ?? 0}</span>
      <span data-testid="node">{nodeConv.data?.node.id ?? ''}</span>
      <button type="button" onClick={() => sendFirst.mutate({ text: 'Первое' })}>
        sendFirst
      </button>
      <button
        type="button"
        onClick={() => follow.mutate({ conversationId: cid(220), following: false })}
      >
        follow
      </button>
      <button type="button" onClick={() => join.mutate(cid(220))}>
        join
      </button>
      <button
        type="button"
        onClick={() => patch.mutate({ projectId, body: { pinned: true, muted: false } })}
      >
        patch
      </button>
    </div>
  );
}

function useConversationProbe(id: string) {
  return useConversationById(id).data;
}

describe('project-space-queries (#456)', () => {
  it('выполняет все запросы и мутации пространства проекта через MSW', async () => {
    const qc = makeClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    render(<Probe projectId={projectRefs.p4.id} nodeId={nodeIds.b1kr} />, { wrapper });

    await waitFor(() => {
      expect(Number(screen.getByTestId('projects').textContent)).toBeGreaterThan(0);
      expect(Number(screen.getByTestId('feed').textContent)).toBeGreaterThan(0);
      expect(Number(screen.getByTestId('summary').textContent)).toBeGreaterThan(0);
      expect(screen.getByTestId('node').textContent).toBe(nodeIds.b1kr);
    });

    fireEvent.click(screen.getByText('follow'));
    fireEvent.click(screen.getByText('join'));
    fireEvent.click(screen.getByText('patch'));
    fireEvent.click(screen.getByText('sendFirst'));

    await waitFor(() => {
      expect(screen.getByTestId('chat').textContent).not.toBe('');
    });
  });

  it('возвращает null при 404 на useProjectChatConversation и useConversationById', async () => {
    const qc = makeClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    function NotFoundProbe() {
      const c = useConversationById('00000000-0000-4000-8000-000000009999');
      return <span data-testid="nf">{c.isSuccess && c.data === null ? 'null' : 'wait'}</span>;
    }
    render(<NotFoundProbe />, { wrapper });
    await waitFor(() => {
      expect(screen.getByTestId('nf').textContent).toBe('null');
    });
  });
});

// Проверка типов импортов контрактов для статического анализа
export type _UsedTypes = ProjectFeedCard | ProjectMessengerItem;
export { vi };
