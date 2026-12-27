// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Permission, ui } from '@nodus/contracts';

import '../../../shared/custom-fields/mocks/custom-fields-handlers.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { MOCK_KB_PROJECT_SPACE_ID, resetMockKbStore } from '../../../shared/mocks/data/kb.js';
import { kbHandlers } from '../api/mocks/kb-handlers.js';
import { KbPage } from '../pages/kb-page.js';

/**
 * Регрессионные UI-тесты переключения баз знаний без мигания и размонтирования (#1219).
 */
const navMocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  params: {} as { spaceId?: string; pageId?: string },
}));

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navMocks.navigate,
  useParams: () => navMocks.params,
  useBlocker: vi.fn(),
}));

const server = setupServer(
  ...kbHandlers,
  http.get('/api/v1/directory/roles', () => HttpResponse.json([])),
  http.get('/api/v1/directory/departments/tree', () => HttpResponse.json([])),
  http.get('/api/v1/directory/users', () => HttpResponse.json({ items: [], nextCursor: null })),
);

/** Авторизует тестового администратора с полными правами на БЗ. */
function loginKbAdmin() {
  useAuthStore.setState({
    user: {
      id: '00000000-0000-4000-8000-000000000001',
      displayName: 'Администратор',
      email: 'admin@nodus.by',
      permissions: [Permission.KB_SPACE_CREATE, Permission.KB_MANAGE_ALL],
      modules: ['kb'],
    } as never,
  });
}

describe('Переключение баз знаний без мигания (#1219)', () => {
  beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
  afterEach(() => {
    cleanup();
    server.resetHandlers();
    resetMockKbStore();
    navMocks.navigate.mockReset();
    navMocks.params = {};
  });
  afterAll(() => server.close());

  it('удерживает текущую базу до готовности новой и не размонтирует рабочую зону', async () => {
    loginKbAdmin();
    const guidePageId = '00000000-0000-4000-8000-00000000b102';
    const projectPageId = '00000000-0000-4000-8000-00000000b401';
    navMocks.params = { pageId: guidePageId };

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <KbPage />
      </QueryClientProvider>,
    );

    const guideFolderBefore = (await screen.findAllByRole('button', { name: 'Начало работы' }))[0]!;
    await screen.findByRole('heading', { name: 'Добро пожаловать в Nodus' });
    const searchInputBefore = screen.getByPlaceholderText(ui.kb.searchPlaceholder);

    let releaseTargetTree!: () => void;
    const targetTreeGate = new Promise<void>((resolve) => {
      releaseTargetTree = resolve;
    });
    server.use(
      http.get(`/api/v1/kb/spaces/${MOCK_KB_PROJECT_SPACE_ID}/tree`, async ({ request }) => {
        await targetTreeGate;
        server.resetHandlers();
        return fetch(request);
      }),
    );

    navMocks.navigate.mockClear();
    const switcher = screen.getByRole('button', { name: ui.kb.tabSpaces });
    fireEvent.pointerDown(switcher, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByText(/База знаний:/i));

    // Пока данные новой базы в полёте, текущая база не пропадает и не перерисовывается.
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(screen.getAllByRole('button', { name: 'Начало работы' })[0]).toBe(guideFolderBefore);
    expect(screen.getByPlaceholderText(ui.kb.searchPlaceholder)).toBe(searchInputBefore);
    expect(navMocks.navigate).not.toHaveBeenCalled();

    // После ответа сервера происходит один переход сразу на первую статью новой базы.
    releaseTargetTree();
    await waitFor(() => {
      expect(navMocks.navigate).toHaveBeenCalledTimes(1);
      expect(navMocks.navigate).toHaveBeenCalledWith({
        to: '/company/kb/pages/$pageId',
        params: { pageId: projectPageId },
      });
    });

    navMocks.params = { pageId: projectPageId };
    rerender(
      <QueryClientProvider client={qc}>
        <KbPage />
      </QueryClientProvider>,
    );

    // Рабочая зона не размонтировалась (тот же input), но сразу показывает новую базу и её статью.
    expect(screen.getByPlaceholderText(ui.kb.searchPlaceholder)).toBe(searchInputBefore);
    expect(screen.getByRole('heading', { name: 'Памятка команды проекта' })).toBeTruthy();
    expect(
      screen.getAllByRole('button', { name: 'Памятка команды проекта' }).length,
    ).toBeGreaterThan(0);
  });

  it('при пустом дереве или ошибке предзагрузки переходит на /company/kb/spaces/$spaceId', async () => {
    loginKbAdmin();
    navMocks.params = { pageId: '00000000-0000-4000-8000-00000000b102' };

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={qc}>
        <KbPage />
      </QueryClientProvider>,
    );
    await screen.findByRole('heading', { name: 'Добро пожаловать в Nodus' });

    // Пустое дерево целевой базы → переход на /kb/spaces/$spaceId.
    server.use(
      http.get(`/api/v1/kb/spaces/${MOCK_KB_PROJECT_SPACE_ID}/tree`, () =>
        HttpResponse.json({ items: [] }),
      ),
    );
    navMocks.navigate.mockClear();
    const switcher = screen.getByRole('button', { name: ui.kb.tabSpaces });
    fireEvent.pointerDown(switcher, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByText(/База знаний:/i));

    await waitFor(() => {
      expect(navMocks.navigate).toHaveBeenCalledWith({
        to: '/company/kb/spaces/$spaceId',
        params: { spaceId: MOCK_KB_PROJECT_SPACE_ID },
      });
    });

    // Сетевая ошибка предзагрузки → безопасный fallback на /kb/spaces/$spaceId.
    qc.removeQueries({ queryKey: ['kb'] });
    server.use(
      http.get(`/api/v1/kb/spaces/${MOCK_KB_PROJECT_SPACE_ID}/tree`, () =>
        HttpResponse.json({ message: 'fail' }, { status: 500 }),
      ),
    );
    navMocks.navigate.mockClear();
    fireEvent.pointerDown(switcher, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByText(/База знаний:/i));

    await waitFor(() => {
      expect(navMocks.navigate).toHaveBeenCalledWith({
        to: '/company/kb/spaces/$spaceId',
        params: { spaceId: MOCK_KB_PROJECT_SPACE_ID },
      });
    });
  });

  it('отменяет летящее переключение базы при размонтировании KbPage (#1219)', async () => {
    loginKbAdmin();
    navMocks.params = { pageId: '00000000-0000-4000-8000-00000000b102' };

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <KbPage />
      </QueryClientProvider>,
    );
    await screen.findByRole('heading', { name: 'Добро пожаловать в Nodus' });

    let releaseTargetTree!: () => void;
    const targetTreeGate = new Promise<void>((resolve) => {
      releaseTargetTree = resolve;
    });
    server.use(
      http.get(`/api/v1/kb/spaces/${MOCK_KB_PROJECT_SPACE_ID}/tree`, async ({ request }) => {
        await targetTreeGate;
        server.resetHandlers();
        return fetch(request);
      }),
    );

    navMocks.navigate.mockClear();
    const switcher = screen.getByRole('button', { name: ui.kb.tabSpaces });
    fireEvent.pointerDown(switcher, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByText(/База знаний:/i));

    // Пользователь уходит из раздела до ответа сервера — navigate не должен вызываться.
    unmount();
    releaseTargetTree();
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(navMocks.navigate).not.toHaveBeenCalled();
  });

  it('открывает ПКМ-меню по закреплённой статье в блоке «Закреплённое» и позволяет открепить её', async () => {
    loginKbAdmin();
    navMocks.params = { pageId: '00000000-0000-4000-8000-00000000b102' };

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={qc}>
        <KbPage />
      </QueryClientProvider>,
    );

    // В моковой базе «Добро пожаловать в Nodus» закреплена и отображается первой в блоке «Закреплённое».
    const pinnedButtons = await screen.findAllByRole('button', {
      name: 'Добро пожаловать в Nodus',
    });
    expect(pinnedButtons.length).toBeGreaterThanOrEqual(2);

    fireEvent.contextMenu(pinnedButtons[0]!);
    const unpinItem = await screen.findByText(ui.kb.unpinPage);
    fireEvent.click(unpinItem);

    // После открепления кнопка остаётся только в основном дереве (1 вместо 2).
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Добро пожаловать в Nodus' }).length).toBe(1);
    });
  });

  it('открывает архивную БЗ по прямому URL, показывает её в переключателе и позволяет восстановить (#1917)', async () => {
    loginKbAdmin();
    const archivedSpaceId = '00000000-0000-4000-8000-00000000b777';
    let restored = false;
    const makeArchivedSummary = () => ({
      id: archivedSpaceId,
      kind: 'corporate' as const,
      projectId: null,
      project: null,
      name: 'Архивный справочник',
      slug: 'arhivnyy-spravochnik',
      description: 'Старые правила',
      icon: 'book-open' as const,
      tone: 1,
      readMode: 'all' as const,
      editMode: 'restricted' as const,
      projectEditMode: 'participants' as const,
      curator: null,
      createdBy: null,
      pageCount: 0,
      isSystem: false,
      archivedAt: restored ? null : '2026-12-20T00:00:00.000Z',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:00.000Z',
      access: {
        canRead: true,
        canEdit: restored,
        canManage: true,
        readOnlyReason: restored ? null : ('space_archived' as const),
      },
    });
    server.use(
      http.get('/api/v1/kb/spaces', ({ request }) => {
        const includeArchived = new URL(request.url).searchParams.get('includeArchived') === 'true';
        return HttpResponse.json({
          items: includeArchived || restored ? [makeArchivedSummary()] : [],
        });
      }),
      http.get(`/api/v1/kb/spaces/${archivedSpaceId}`, () =>
        HttpResponse.json({ ...makeArchivedSummary(), accessRules: [] }),
      ),
      http.get(`/api/v1/kb/spaces/${archivedSpaceId}/tree`, () => HttpResponse.json({ items: [] })),
      http.post(`/api/v1/kb/spaces/${archivedSpaceId}/restore`, () => {
        restored = true;
        return HttpResponse.json({ ...makeArchivedSummary(), accessRules: [] });
      }),
    );

    navMocks.params = { spaceId: archivedSpaceId };
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={qc}>
        <KbPage />
      </QueryClientProvider>,
    );

    // Архивная база открывается по прямому URL с баннером архива и кнопкой восстановления.
    await screen.findByText(ui.kb.spaceArchivedBanner);
    const restoreBtn = screen.getByRole('button', { name: ui.kb.restoreSpace });
    fireEvent.click(restoreBtn);
    await waitFor(() => {
      expect(screen.queryByText(ui.kb.spaceArchivedBanner)).toBeNull();
    });
  });
});
