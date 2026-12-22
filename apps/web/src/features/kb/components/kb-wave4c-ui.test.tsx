// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ui, type KbPageDetail, type KbSpaceDetail, type KbTreeResponse } from '@nodus/contracts';

import { kbKeys } from '../api/kb-keys.js';
import { useKbPageLifecycle } from '../api/kb-queries.js';
import { KbPage } from '../pages/kb-page.js';
import { KbProjectTab } from './kb-project-tab.js';
import { KbSpaceDialog } from './kb-space-dialog.js';
import { KbSpaceWorkspace } from './kb-space-workspace.js';

const navMocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  params: {} as { spaceId?: string; pageId?: string },
}));

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navMocks.navigate,
  useParams: () => navMocks.params,
  useBlocker: vi.fn(),
}));

const SPACE_ID = '00000000-0000-4000-8000-00000000b901';
const PAGE_ID = '00000000-0000-4000-8000-00000000b911';
const PROJECT_ID = '00000000-0000-4000-8000-00000000c901';

const baseSpace: KbSpaceDetail = {
  id: SPACE_ID,
  kind: 'corporate',
  projectId: null,
  project: null,
  name: 'Регламенты',
  slug: 'reglamenty',
  description: '',
  icon: 'book-open',
  tone: 1,
  readMode: 'all',
  editMode: 'restricted',
  projectEditMode: 'participants',
  curator: null,
  pageCount: 1,
  isSystem: false,
  archivedAt: null,
  createdBy: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
  access: { canRead: true, canEdit: true, canManage: true, readOnlyReason: null },
  accessRules: [],
};

const basePage: KbPageDetail = {
  id: PAGE_ID,
  spaceId: SPACE_ID,
  spaceName: 'Регламенты',
  spaceKind: 'corporate',
  projectId: null,
  parentId: null,
  kind: 'page',
  title: 'Исходный заголовок',
  contentMarkdown: 'Исходный текст',
  contentSha: 'a'.repeat(64),
  status: 'published',
  sortOrder: 0,
  isPinned: false,
  version: 1,
  author: null,
  updatedBy: { id: 'u-1', displayName: 'Автор', avatarUrl: null },
  curator: null,
  breadcrumbs: [],
  attachments: [],
  publishedAt: '2026-12-01T10:00:00.000Z',
  archivedAt: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
  access: { canRead: true, canEdit: true, canManage: true, readOnlyReason: null },
};

const server = setupServer(
  http.get('/api/v1/directory/roles', () => HttpResponse.json([])),
  http.get('/api/v1/directory/departments/tree', () => HttpResponse.json([])),
  http.get('/api/v1/directory/users', () => HttpResponse.json({ items: [], nextCursor: null })),
);

function makeQc() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

describe('PR 4C Web UI: W11-18, W11-19, W11-20, W11-21 (#1709)', () => {
  beforeAll(() => server.listen({ onUnhandledRequest: 'bypass' }));
  afterEach(() => {
    cleanup();
    server.resetHandlers();
    navMocks.navigate.mockReset();
    navMocks.params = {};
    vi.restoreAllMocks();
  });
  afterAll(() => server.close());

  it('W11-18: фоновое обновление версии не стирает текст редактора и сразу показывает баннер конфликта', async () => {
    const patchBodies: Record<string, unknown>[] = [];
    server.use(
      http.get(`/api/v1/kb/spaces/${SPACE_ID}`, () => HttpResponse.json(baseSpace)),
      http.get(`/api/v1/kb/spaces/${SPACE_ID}/tree`, () =>
        HttpResponse.json({
          spaceId: SPACE_ID,
          items: [
            {
              id: PAGE_ID,
              spaceId: SPACE_ID,
              parentId: null,
              kind: 'page',
              title: basePage.title,
              status: 'published',
              sortOrder: 0,
              isPinned: false,
              curatorId: null,
              version: 1,
              updatedAt: basePage.updatedAt,
            },
          ],
        }),
      ),
      http.get(`/api/v1/kb/pages/${PAGE_ID}`, () => HttpResponse.json(basePage)),
      http.patch(`/api/v1/kb/pages/${PAGE_ID}`, async ({ request }) => {
        patchBodies.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ ...basePage, version: 3 });
      }),
    );

    const qc = makeQc();
    render(
      <QueryClientProvider client={qc}>
        <KbSpaceWorkspace spaceId={SPACE_ID} selectedPageId={PAGE_ID} onSelectPage={vi.fn()} />
      </QueryClientProvider>,
    );

    const editBtn = await screen.findByRole('button', { name: ui.kb.edit });
    fireEvent.click(editBtn);

    const titleInput = await screen.findByPlaceholderText(ui.kb.titlePlaceholder);
    fireEvent.change(titleInput, { target: { value: 'Мой несохранённый заголовок' } });

    // Имитируем WS-рефетч: другой сотрудник сохранил v2.
    qc.setQueryData<KbPageDetail>(kbKeys.page(PAGE_ID), {
      ...basePage,
      version: 2,
      title: 'Чужой заголовок v2',
      updatedBy: { id: 'u-2', displayName: 'Коллега', avatarUrl: null },
    });

    // Баннер конфликта появился автоматически, но введённый заголовок НЕ сбросился!
    await screen.findByText(ui.kb.versionConflictTitle);
    expect((screen.getByPlaceholderText(ui.kb.titlePlaceholder) as HTMLInputElement).value).toBe(
      'Мой несохранённый заголовок',
    );

    // Обычное сохранение шлёт зафиксированный expectedVersion=1 (не мутированный 2).
    fireEvent.click(screen.getByRole('button', { name: ui.kb.save }));
    await waitFor(() => expect(patchBodies.length).toBeGreaterThan(0));
    expect(patchBodies[0]?.expectedVersion).toBe(1);
  });

  it('W11-19: KbSpaceDialog не сбрасывает введённые поля при фоновом обновлении пропа space', () => {
    const qc = makeQc();
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <KbSpaceDialog open space={baseSpace} onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );
    const input = screen.getByPlaceholderText(ui.kb.fieldNamePlaceholder) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Новое название в форме' } });

    // Имитируем фоновый WS-рефетч `space` с новым объектом и тем же `id`.
    rerender(
      <QueryClientProvider client={qc}>
        <KbSpaceDialog
          open
          space={{ ...baseSpace, updatedAt: '2026-12-01T12:00:00.000Z' }}
          onOpenChange={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(
      (screen.getByPlaceholderText(ui.kb.fieldNamePlaceholder) as HTMLInputElement).value,
    ).toBe('Новое название в форме');
  });

  it('W11-20: useKbPageLifecycle.remove синхронно вырезает удалённый pageId из кэша дерева', async () => {
    server.use(
      http.delete(`/api/v1/kb/pages/${PAGE_ID}`, () => new HttpResponse(null, { status: 204 })),
    );
    const qc = makeQc();
    const tree: KbTreeResponse = {
      spaceId: SPACE_ID,
      items: [
        {
          id: PAGE_ID,
          spaceId: SPACE_ID,
          parentId: null,
          kind: 'page',
          title: 'Удаляемая',
          status: 'draft',
          sortOrder: 0,
          isPinned: false,
          curatorId: null,
          version: 1,
          updatedAt: basePage.updatedAt,
        },
      ],
    };
    qc.setQueryData(kbKeys.tree(SPACE_ID, false), tree);
    qc.setQueryData(kbKeys.tree(SPACE_ID, true), tree);

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useKbPageLifecycle(SPACE_ID), { wrapper });
    await result.current.remove.mutateAsync(PAGE_ID);

    expect(qc.getQueryData<KbTreeResponse>(kbKeys.tree(SPACE_ID, false))?.items).toEqual([]);
    expect(qc.getQueryData<KbTreeResponse>(kbKeys.tree(SPACE_ID, true))?.items).toEqual([]);
  });

  it('W11-21: KbProjectTab и KbPage показывают явные экраны ошибок и 404 вместо скелетона/подмены', async () => {
    server.use(
      http.get(`/api/v1/kb/projects/${PROJECT_ID}`, () =>
        HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'fail' }, { status: 500 }),
      ),
      http.get('/api/v1/kb/spaces', () => HttpResponse.json({ items: [baseSpace] })),
    );

    const qc1 = makeQc();
    render(
      <QueryClientProvider client={qc1}>
        <KbProjectTab projectId={PROJECT_ID} />
      </QueryClientProvider>,
    );
    await screen.findByText(ui.kb.loadErrorTitle);
    expect(screen.getByRole('button', { name: ui.kb.retryLoad })).toBeTruthy();

    cleanup();
    navMocks.params = { spaceId: '00000000-0000-4000-8000-000000009999' };
    const qc2 = makeQc();
    render(
      <QueryClientProvider client={qc2}>
        <KbPage />
      </QueryClientProvider>,
    );
    await screen.findByText(ui.kb.spaceNotFoundTitle);
  });

  it('W11-18/21: ошибка сети в loadFresh не стирает текст, а фоновый 404 заменяет кэш экраном ошибки', async () => {
    let failGetPage = false;
    server.use(
      http.get(`/api/v1/kb/spaces/${SPACE_ID}`, () => HttpResponse.json(baseSpace)),
      http.get(`/api/v1/kb/spaces/${SPACE_ID}/tree`, () =>
        HttpResponse.json({
          spaceId: SPACE_ID,
          items: [
            {
              id: PAGE_ID,
              spaceId: SPACE_ID,
              parentId: null,
              kind: 'page',
              title: basePage.title,
              status: 'published',
              sortOrder: 0,
              isPinned: false,
              curatorId: null,
              version: 1,
              updatedAt: basePage.updatedAt,
            },
          ],
        }),
      ),
      http.get(`/api/v1/kb/pages/${PAGE_ID}`, () =>
        failGetPage
          ? HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'net err' }, { status: 500 })
          : HttpResponse.json(basePage),
      ),
    );

    const qc = makeQc();
    render(
      <QueryClientProvider client={qc}>
        <KbSpaceWorkspace spaceId={SPACE_ID} selectedPageId={PAGE_ID} onSelectPage={vi.fn()} />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: ui.kb.edit }));
    const titleInput = (await screen.findByPlaceholderText(
      ui.kb.titlePlaceholder,
    )) as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: 'Несохранённый черновик' } });

    qc.setQueryData<KbPageDetail>(kbKeys.page(PAGE_ID), { ...basePage, version: 2 });
    await screen.findByText(ui.kb.versionConflictTitle);

    failGetPage = true;
    fireEvent.click(screen.getByRole('button', { name: ui.kb.loadFreshVersion }));
    await waitFor(() =>
      expect((screen.getByPlaceholderText(ui.kb.titlePlaceholder) as HTMLInputElement).value).toBe(
        'Несохранённый черновик',
      ),
    );

    // Фоновая потеря доступа (404) по WS закрывает закэшированный контент экраном ошибки.
    server.use(
      http.get(`/api/v1/kb/pages/${PAGE_ID}`, () =>
        HttpResponse.json({ code: 'NOT_FOUND', message: 'missing' }, { status: 404 }),
      ),
    );
    await qc.invalidateQueries({ queryKey: kbKeys.page(PAGE_ID) });
    await screen.findByText(ui.kb.notFoundTitle);
  });
});
