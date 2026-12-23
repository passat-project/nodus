// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type {
  ProjectDetail,
  ProjectGroup,
  ProjectListItem,
  ProjectType,
  UserRef,
} from '@nodus/contracts';
import { SYSTEM_FIELD_IDS } from '@nodus/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';

import { useArchiveProject, useTransferProject, useUnarchiveProject } from './project-mutations.js';
import { projectsKeys } from '../../../shared/api/projects-list.js';
import { usersListKey } from '../../../shared/api/users-list.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import type { JournalPages } from './project-mutation-helpers.js';

/** Мутации проектов (#52, #631), часть 2: метки статусов (Т6) и передача
 *  руководства (Т5). Вынесено из project-mutations.test.tsx (лимит строк
 *  файла); фикстуры и хелперы продублированы. */
const server = setupServer();

const ME = '20000000-0000-4000-8000-000000000001';
const ASSISTANT = '20000000-0000-4000-8000-000000000002';
const NEW_MANAGER = '20000000-0000-4000-8000-000000000003';
const OTHER_MEMBER = '20000000-0000-4000-8000-000000000004';
const TYPE_ID = '00000000-0000-4000-8000-0000000000t1';
const PORTFOLIO_ID = '00000000-0000-4000-8000-0000000000g1';

function userRef(id: string, name: string): UserRef {
  return { id, displayName: name, avatarUrl: null };
}

const ME_REF = userRef(ME, 'Я Первый');

function listItem(extra: Partial<ProjectListItem> = {}): ProjectListItem {
  return {
    id: '10000000-0000-4000-8000-000000000001',
    code: null,
    name: 'Школа в Микрорайоне',
    color: 'blue',
    manager: ME_REF,
    assistants: [userRef(ASSISTANT, 'Помощник')],
    myMembership: { manager: true, assistant: false, participant: false, observer: false },
    visibility: 'open',
    status: 'completed',
    workflowId: '51000000-0000-4000-8000-000000000001',
    stage: {
      id: '51000000-0000-4000-8100-000000000005',
      name: 'Завершён',
      order: 4,
      systemState: 'closed',
      color: 'success',
      outcome: 'success',
    },
    archivedAt: null,
    type: { id: TYPE_ID, name: 'Договор' },
    portfolio: null,
    client: null,
    membersCount: 2,
    membersPreview: [ME_REF, userRef(ASSISTANT, 'Помощник')],
    endDate: null,
    activityAt: '2026-11-01T10:00:00.000Z',
    ...extra,
  };
}

function detail(extra: Partial<ProjectDetail> = {}): ProjectDetail {
  const item = listItem();
  return {
    ...item,
    description: '',
    creator: ME_REF,
    observers: [],
    startDate: null,
    completedAt: null,
    archivedAt: null,
    customFields: { [SYSTEM_FIELD_IDS.projectCode]: 'Ш-100' },
    customFieldRefs: [],
    access: {
      canManage: true,
      canManageMembers: true,
      canJoin: false,
      canLeave: false,
      canPostToChannel: true,
      canMakeSecret: true,
      canTransfer: true,
      canArchive: true,
      canUnarchive: false,
    },
    structureSummary: { nodeCount: 0, hasTaskNodes: false },
    createdAt: '2026-11-01T09:00:00.000Z',
    ...extra,
  };
}

function pages(items: ProjectListItem[]): JournalPages {
  return { pages: [{ items, nextCursor: null }], pageParams: [null] };
}

function makeClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function hook<T>(qc: QueryClient, fn: () => T) {
  return renderHook(fn, {
    wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
  });
}

/** Кэш журнала с фильтрами (key[2] — фильтры журнала) + справочники. */
function seedJournal(
  qc: QueryClient,
  items: ProjectListItem[],
  filters: Record<string, unknown> = { scope: 'all' },
) {
  qc.setQueryData(projectsKeys.journal(filters as never), pages(items));
  qc.setQueryData(usersListKey, {
    items: [
      ME_REF,
      userRef(ASSISTANT, 'Помощник'),
      userRef(NEW_MANAGER, 'Новый'),
      userRef(OTHER_MEMBER, 'Другой'),
    ],
    nextCursor: null,
  });
  qc.setQueryData<ProjectType[]>(projectsKeys.types(), [{ id: TYPE_ID, name: 'Договор' }] as never);
  qc.setQueryData<ProjectGroup[]>(projectsKeys.groups(), [
    { id: PORTFOLIO_ID, name: 'Брестская область' },
  ] as never);
}

beforeAll(() => {
  useAuthStore.setState({
    status: 'authenticated',
    accessToken: 'test-token',
    user: {
      id: ME,
      email: 'me@nodus.by',
      displayName: 'Я Первый',
      permissions: [],
      modules: ['projects'],
    },
  });
  server.listen({ onUnhandledRequest: 'error' });
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe('useArchiveProject / useUnarchiveProject (#856)', () => {
  const ID = '10000000-0000-4000-8000-000000000001';

  it('архивация оптимистично ставит archivedAt и заменяет кэш серверным DTO', async () => {
    let resolveArchive!: (project: ProjectDetail) => void;
    server.use(
      http.post('/api/v1/projects/:id/archive', () =>
        new Promise<ProjectDetail>((resolve) => {
          resolveArchive = resolve;
        }).then((project) => HttpResponse.json(project)),
      ),
    );

    const qc = makeClient();
    seedJournal(qc, [listItem()]);
    qc.setQueryData(projectsKeys.detail(ID), detail());

    const { result } = hook(qc, () => useArchiveProject());
    result.current.mutate({ id: ID });

    await waitFor(() => {
      expect(qc.getQueryData<ProjectDetail>(projectsKeys.detail(ID))?.archivedAt).not.toBeNull();
    });
    expect(qc.getQueryData<ProjectDetail>(projectsKeys.detail(ID))?.status).toBe('archived');

    const now = '2026-12-01T10:00:00.000Z';
    resolveArchive(detail({ id: ID, status: 'archived', archivedAt: now }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(qc.getQueryData<ProjectDetail>(projectsKeys.detail(ID))?.archivedAt).toBe(now);
    expect(
      qc.getQueryData<JournalPages>(projectsKeys.journal({ scope: 'all' } as never))?.pages[0]
        ?.items[0]?.archivedAt,
    ).toBe(now);
  });

  it('возврат из архива снимает archivedAt и сохраняет статус маршрута', async () => {
    server.use(
      http.post('/api/v1/projects/:id/unarchive', () =>
        HttpResponse.json(detail({ id: ID, status: 'completed', archivedAt: null })),
      ),
    );

    const qc = makeClient();
    seedJournal(qc, [listItem({ status: 'archived', archivedAt: '2026-11-10T10:00:00.000Z' })]);
    qc.setQueryData(
      projectsKeys.detail(ID),
      detail({ status: 'archived', archivedAt: '2026-11-10T10:00:00.000Z' }),
    );

    const { result } = hook(qc, () => useUnarchiveProject());
    result.current.mutate({ id: ID });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(qc.getQueryData<ProjectDetail>(projectsKeys.detail(ID))?.archivedAt).toBeNull();
    expect(qc.getQueryData<ProjectDetail>(projectsKeys.detail(ID))?.status).toBe('completed');
  });
});

describe('useTransferProject: передача руководства (Т5)', () => {
  const ID = '10000000-0000-4000-8000-000000000001';

  it('руководитель заменяется, он же уходит из помощников (оптимистично)', async () => {
    server.use(
      http.post('/api/v1/projects/:id/transfer', () =>
        HttpResponse.json(
          detail({
            id: ID,
            manager: userRef(NEW_MANAGER, 'Новый'),
            assistants: [userRef(OTHER_MEMBER, 'Другой')],
          }),
        ),
      ),
    );

    const qc = makeClient();
    seedJournal(qc, [
      listItem({ assistants: [userRef(NEW_MANAGER, 'Новый'), userRef(OTHER_MEMBER, 'Другой')] }),
    ]);
    qc.setQueryData(
      projectsKeys.detail(ID),
      detail({ assistants: [userRef(NEW_MANAGER, 'Новый'), userRef(OTHER_MEMBER, 'Другой')] }),
    );

    const { result } = hook(qc, () => useTransferProject(ID));
    result.current.mutate({ managerId: NEW_MANAGER, manager: userRef(NEW_MANAGER, 'Новый') });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    const journalRow = qc.getQueryData<JournalPages>(
      projectsKeys.journal({ scope: 'all' } as never),
    )!.pages[0]!.items[0]!;
    expect(journalRow.manager?.id).toBe(NEW_MANAGER);
    expect(journalRow.assistants.map((a) => a.id)).toEqual([OTHER_MEMBER]);
  });
});
