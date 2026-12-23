// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectDetail, ProjectListItem } from '@nodus/contracts';

import { projectsKeys } from '../../../shared/api/projects-list.js';
import type { JournalPages } from './project-mutation-helpers.js';
import { useTogglePinProject } from './project-pin-mutations.js';

const apiMock = vi.fn();
vi.mock('../../../shared/api-client.js', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}));
vi.mock('../../../shared/api/error-toast.js', () => ({
  toastApiError: vi.fn(),
}));

function makeItem(id: string, overrides: Partial<ProjectListItem> = {}): ProjectListItem {
  return {
    id,
    code: null,
    name: `Проект ${id}`,
    color: 'blue',
    manager: null,
    assistants: [],
    myMembership: { manager: true, assistant: false, participant: false, observer: false },
    visibility: 'open',
    status: 'active',
    workflowId: '51000000-0000-4000-8000-000000000001',
    stage: {
      id: '51000000-0000-4000-8100-000000000001',
      name: 'В работе',
      order: 0,
      systemState: 'active',
      color: 'neutral',
      outcome: null,
    },
    archivedAt: null,
    type: null,
    portfolio: null,
    client: null,
    membersCount: 1,
    membersPreview: [],
    endDate: null,
    activityAt: '2026-12-20T10:00:00.000Z',
    isPinned: false,
    pinnedAt: null,
    ...overrides,
  };
}

describe('useTogglePinProject', () => {
  beforeEach(() => {
    apiMock.mockReset();
  });

  it('оптимистично поднимает закреплённый проект вверх журнала и обновляет карточку', async () => {
    let resolveReq!: () => void;
    apiMock.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveReq = resolve;
        }),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const journalKey = projectsKeys.journal({ scope: 'all' });
    qc.setQueryData<JournalPages>(journalKey, {
      pageParams: [null],
      pages: [{ items: [makeItem('p1'), makeItem('p2')], nextCursor: null }],
    });
    qc.setQueryData<ProjectDetail>(projectsKeys.detail('p2'), {
      ...makeItem('p2'),
      description: '',
      creator: { id: 'u1', displayName: 'Автор', avatarUrl: null },
      observers: [],
      startDate: null,
      completedAt: null,
      customFields: {},
      customFieldRefs: [],
      access: {
        canManage: true,
        canManageMembers: false,
        canJoin: false,
        canLeave: false,
        canPostToChannel: true,
        canTransfer: false,
        canArchive: false,
        canUnarchive: false,
      },
      structureSummary: { nodeCount: 0, hasTaskNodes: false },
      createdAt: '2026-12-20T10:00:00.000Z',
    });

    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useTogglePinProject(), { wrapper });

    act(() => {
      result.current.mutate({ id: 'p2', pinned: true });
    });

    await waitFor(() => {
      const journal = qc.getQueryData<JournalPages>(journalKey);
      expect(journal?.pages[0]?.items.map((item) => item.id)).toEqual(['p2', 'p1']);
      expect(journal?.pages[0]?.items[0]?.isPinned).toBe(true);
      expect(qc.getQueryData<ProjectDetail>(projectsKeys.detail('p2'))?.isPinned).toBe(true);
    });

    expect(apiMock).toHaveBeenCalledWith('/projects/p2/pin', { method: 'POST' });
    resolveReq();
  });

  it('откатывает закрепление в журнале и карточке при ошибке сервера', async () => {
    apiMock.mockRejectedValue(new Error('network fail'));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const journalKey = projectsKeys.journal({ scope: 'all' });
    qc.setQueryData<JournalPages>(journalKey, {
      pageParams: [null],
      pages: [{ items: [makeItem('p1'), makeItem('p2')], nextCursor: null }],
    });

    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useTogglePinProject(), { wrapper });

    act(() => {
      result.current.mutate({ id: 'p2', pinned: true });
    });

    await waitFor(() => expect(result.current.isError).toBe(true));

    const journal = qc.getQueryData<JournalPages>(journalKey);
    expect(journal?.pages[0]?.items.map((item) => item.id)).toEqual(['p1', 'p2']);
    expect(journal?.pages[0]?.items[1]?.isPinned).toBe(false);
  });
});
