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

/** Создаёт тестовую строку списка проектов для сценариев гонок пинов. */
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

/** Создаёт тестовую деталь проекта для сверки свежести `dataUpdatedAt`. */
function makeDetail(id: string, overrides: Partial<ProjectListItem> = {}): ProjectDetail {
  return {
    ...makeItem(id, overrides),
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
      canMakeSecret: false,
      canTransfer: false,
      canArchive: false,
      canUnarchive: false,
    },
    structureSummary: { nodeCount: 0, hasTaskNodes: false },
    createdAt: '2026-12-20T10:00:00.000Z',
  };
}

/** Сценарии последовательных кликов, гонок и выбора базового снимка при откате `useTogglePinProject`. */
describe('useTogglePinProject (гонки и откаты)', () => {
  beforeEach(() => {
    apiMock.mockReset();
  });

  it('двойной клик по одному проекту с падением обоих запросов откатывается к исходному false (без призрачного пина)', async () => {
    const rejects: Array<(err: Error) => void> = [];
    apiMock.mockImplementation(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejects.push(reject);
        }),
    );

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
      result.current.mutate({ id: 'p2', pinned: false });
    });

    await waitFor(() => expect(rejects.length).toBe(1));
    act(() => {
      rejects[0]!(new Error('offline 1'));
    });

    await waitFor(() => expect(rejects.length).toBe(2));
    act(() => {
      rejects[1]!(new Error('offline 2'));
    });

    await waitFor(() => {
      const items = qc.getQueryData<JournalPages>(journalKey)?.pages[0]?.items ?? [];
      expect(items.find((i) => i.id === 'p2')?.isPinned).toBe(false);
      expect(items.find((i) => i.id === 'p2')?.pinnedAt).toBeNull();
    });
  });

  it('тройной клик (true → false → true) при падении первого запроса не перетирает более свежий клик', async () => {
    const deferred: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];
    apiMock.mockImplementation(
      () =>
        new Promise<void>((resolve, reject) => {
          deferred.push({ resolve, reject });
        }),
    );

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
      result.current.mutate({ id: 'p2', pinned: false });
      result.current.mutate({ id: 'p2', pinned: true });
    });

    await waitFor(() => expect(deferred.length).toBe(1));
    act(() => {
      deferred[0]!.reject(new Error('transient'));
    });

    await waitFor(() => expect(deferred.length).toBe(2));
    // Более свежий оптимистичный клик (true) не затёрт падением первого запроса.
    expect(
      qc.getQueryData<JournalPages>(journalKey)?.pages[0]?.items.find((i) => i.id === 'p2')
        ?.isPinned,
    ).toBe(true);

    act(() => {
      deferred[1]!.resolve();
    });
    await waitFor(() => expect(deferred.length).toBe(3));
    act(() => {
      deferred[2]!.resolve();
    });
    await waitFor(() => {
      expect(
        qc.getQueryData<JournalPages>(journalKey)?.pages[0]?.items.find((i) => i.id === 'p2')
          ?.isPinned,
      ).toBe(true);
    });
  });

  it('предпочитает наиболее свежий dataUpdatedAt при откате между закрытой карточкой и журналом', async () => {
    apiMock.mockRejectedValue(new Error('offline'));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const journalKey = projectsKeys.journal({ scope: 'all' });
    const detailKey = projectsKeys.detail('p2');
    qc.setQueryData<ProjectDetail>(
      detailKey,
      makeDetail('p2', { isPinned: false, pinnedAt: null }),
      { updatedAt: 100 },
    );
    qc.setQueryData<JournalPages>(
      journalKey,
      {
        pageParams: [null],
        pages: [
          {
            items: [
              makeItem('p2', { isPinned: true, pinnedAt: '2026-12-23T12:00:00.000000Z' }),
              makeItem('p1'),
            ],
            nextCursor: null,
          },
        ],
      },
      { updatedAt: 500 },
    );

    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useTogglePinProject(), { wrapper });

    act(() => {
      result.current.mutate({ id: 'p2', pinned: false });
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(
      qc.getQueryData<JournalPages>(journalKey)?.pages[0]?.items.find((i) => i.id === 'p2')
        ?.isPinned,
    ).toBe(true);
  });
});
