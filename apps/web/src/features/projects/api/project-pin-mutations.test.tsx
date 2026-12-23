// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Paginated, ProjectDetail, ProjectListItem } from '@nodus/contracts';

import { counterpartyRelationsKeys } from '../../../shared/api/counterparty-relations.js';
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

  it('оптимистично поднимает закреплённый проект вверх журнала, карточек связей и детали', async () => {
    let resolveReq!: () => void;
    apiMock.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveReq = resolve;
        }),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const journalKey = projectsKeys.journal({ scope: 'all' });
    const clientKey = counterpartyRelationsKeys.projects('c1');
    const memberKey = ['projects', 'member', 'u1'] as const;
    qc.setQueryData<JournalPages>(journalKey, {
      pageParams: [null],
      pages: [{ items: [makeItem('p1'), makeItem('p2')], nextCursor: null }],
    });
    qc.setQueryData<Paginated<ProjectListItem>>(clientKey, {
      items: [makeItem('p1'), makeItem('p2')],
      nextCursor: null,
    });
    qc.setQueryData<Paginated<ProjectListItem>>(memberKey, {
      items: [makeItem('p1'), makeItem('p2')],
      nextCursor: null,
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
      expect(qc.getQueryData<JournalPages>(journalKey)?.pages[0]?.items.map((i) => i.id)).toEqual([
        'p2',
        'p1',
      ]);
      expect(
        qc.getQueryData<Paginated<ProjectListItem>>(clientKey)?.items.map((i) => i.id),
      ).toEqual(['p2', 'p1']);
      expect(
        qc.getQueryData<Paginated<ProjectListItem>>(memberKey)?.items.map((i) => i.id),
      ).toEqual(['p2', 'p1']);
      expect(qc.getQueryData<ProjectDetail>(projectsKeys.detail('p2'))?.isPinned).toBe(true);
    });

    expect(apiMock).toHaveBeenCalledWith('/projects/p2/pin', { method: 'POST' });
    resolveReq();
  });

  it('точечно откатывает только упавший проект, сохраняя параллельный оптимистичный пин соседней строки', async () => {
    let rejectFirst!: (err: Error) => void;
    let resolveSecond!: () => void;
    apiMock
      .mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveSecond = resolve;
          }),
      );

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const journalKey = projectsKeys.journal({ scope: 'all' });
    qc.setQueryData<JournalPages>(journalKey, {
      pageParams: [null],
      pages: [
        {
          items: [
            makeItem('p1', { activityAt: '2026-12-22T10:00:00.000Z' }),
            makeItem('p2', { activityAt: '2026-12-21T10:00:00.000Z' }),
            makeItem('p3', { activityAt: '2026-12-20T10:00:00.000Z' }),
          ],
          nextCursor: null,
        },
      ],
    });

    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useTogglePinProject(), { wrapper });

    act(() => {
      result.current.mutate({ id: 'p2', pinned: true });
      result.current.mutate({ id: 'p3', pinned: true });
    });

    await waitFor(() => {
      const items = qc.getQueryData<JournalPages>(journalKey)?.pages[0]?.items ?? [];
      expect(items.find((i) => i.id === 'p2')?.isPinned).toBe(true);
      expect(items.find((i) => i.id === 'p3')?.isPinned).toBe(true);
    });

    act(() => {
      rejectFirst(new Error('network fail'));
    });

    await waitFor(() => {
      const items = qc.getQueryData<JournalPages>(journalKey)?.pages[0]?.items ?? [];
      expect(items.find((i) => i.id === 'p2')?.isPinned).toBe(false);
      expect(items.find((i) => i.id === 'p3')?.isPinned).toBe(true);
      expect(items[0]?.id).toBe('p3');
    });

    act(() => {
      resolveSecond();
    });
  });

  it('сохраняет порядок незакреплённых строк при не-дефолтной сортировке журнала (sortBy: name)', async () => {
    apiMock.mockResolvedValue(undefined);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const journalKey = projectsKeys.journal({ scope: 'all', sortBy: 'name', sortDir: 'asc' });
    qc.setQueryData<JournalPages>(journalKey, {
      pageParams: [null],
      pages: [
        {
          items: [
            makeItem('a', { name: 'А', activityAt: '2026-12-10T10:00:00.000Z' }),
            makeItem('b', { name: 'Б', activityAt: '2026-12-20T10:00:00.000Z' }),
            makeItem('c', { name: 'В', activityAt: '2026-12-15T10:00:00.000Z' }),
          ],
          nextCursor: null,
        },
      ],
    });

    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useTogglePinProject(), { wrapper });

    act(() => {
      result.current.mutate({ id: 'c', pinned: true });
    });

    await waitFor(() => {
      const ids = qc.getQueryData<JournalPages>(journalKey)?.pages[0]?.items.map((i) => i.id);
      expect(ids).toEqual(['c', 'a', 'b']);
    });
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

  it('учитывает ext.sort во вкладке «Проекты» сотрудника (пустой sort не морозит порядок)', async () => {
    apiMock.mockResolvedValue(undefined);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const memberEmptySortKey = ['projects', 'member', 'u1', { ext: { sort: [] } }] as const;
    const memberWithSortKey = [
      'projects',
      'member',
      'u1',
      { ext: JSON.stringify({ sort: [{ field: 'name', dir: 'asc' }] }) },
    ] as const;
    const memberBrokenExtKey = ['projects', 'member', 'u1', { ext: '{broken' }] as const;
    const items = () => [
      makeItem('a', { activityAt: '2026-12-10T10:00:00.000Z' }),
      makeItem('b', { activityAt: '2026-12-20T10:00:00.000Z' }),
      makeItem('c', { activityAt: '2026-12-15T10:00:00.000Z' }),
    ];
    qc.setQueryData<Paginated<ProjectListItem>>(memberEmptySortKey, {
      items: items(),
      nextCursor: null,
    });
    qc.setQueryData<Paginated<ProjectListItem>>(memberWithSortKey, {
      items: items(),
      nextCursor: null,
    });
    qc.setQueryData<Paginated<ProjectListItem>>(memberBrokenExtKey, {
      items: items(),
      nextCursor: null,
    });

    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useTogglePinProject(), { wrapper });

    act(() => {
      result.current.mutate({ id: 'c', pinned: true });
    });

    await waitFor(() => {
      expect(
        qc.getQueryData<Paginated<ProjectListItem>>(memberEmptySortKey)?.items.map((i) => i.id),
      ).toEqual(['c', 'b', 'a']);
      expect(
        qc.getQueryData<Paginated<ProjectListItem>>(memberWithSortKey)?.items.map((i) => i.id),
      ).toEqual(['c', 'a', 'b']);
      expect(
        qc.getQueryData<Paginated<ProjectListItem>>(memberBrokenExtKey)?.items.map((i) => i.id),
      ).toEqual(['c', 'a', 'b']);
    });
  });

  it('предпочитает наиболее свежий dataUpdatedAt при откате между закрытой карточкой и журналом', async () => {
    apiMock.mockRejectedValue(new Error('offline'));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const journalKey = projectsKeys.journal({ scope: 'all' });
    const detailKey = projectsKeys.detail('p2');
    qc.setQueryData<ProjectDetail>(
      detailKey,
      {
        ...makeItem('p2', { isPinned: false, pinnedAt: null }),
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
      },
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
