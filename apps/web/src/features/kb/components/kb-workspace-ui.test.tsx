// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Permission, ui } from '@nodus/contracts';

import '../../../shared/custom-fields/mocks/custom-fields-handlers.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import {
  MOCK_KB_GUIDE_SPACE_ID,
  MOCK_KB_PROJECT_SPACE_ID,
  resetMockKbStore,
} from '../../../shared/mocks/data/kb.js';
import { kbHandlers } from '../api/mocks/kb-handlers.js';
import { KbPage } from '../pages/kb-page.js';

/**
 * Поведенческие UI-тесты вкладки `/company/kb` (`KbPage`, `KbSpaceWorkspace`, `KbTree`,
 * `KbArticleHeader`, `KbRightPanel`, `KbRevisionsPanel`, `KbNodeTitleDialog`) (#1208).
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

/** Авторизует тестового администратора БЗ с полными правами. */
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

function renderWithQuery(node: React.ReactElement) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}

describe('Экран «База знаний» (KbPage + KbSpaceWorkspace + KbTree + KbRightPanel)', () => {
  beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
  afterEach(() => {
    cleanup();
    server.resetHandlers();
    resetMockKbStore();
    navMocks.navigate.mockReset();
    navMocks.params = {};
  });
  afterAll(() => server.close());

  it('открывает «Руководство по Nodus», ищет по базе, открывает оглавление, версии и создаёт статью', async () => {
    useAuthStore.setState({
      user: {
        id: '00000000-0000-4000-8000-000000000001',
        displayName: 'Администратор',
        email: 'admin@nodus.by',
        permissions: [Permission.KB_SPACE_CREATE, Permission.KB_MANAGE_ALL],
        modules: ['kb', 'projects'],
      } as never,
    });
    navMocks.params = {
      spaceId: MOCK_KB_GUIDE_SPACE_ID,
      pageId: '00000000-0000-4000-8000-00000000b102',
    };

    renderWithQuery(<KbPage />);

    // Загружается список баз и открывается статья «Добро пожаловать в Nodus».
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Добро пожаловать в Nodus' })).toBeTruthy();
    });

    // Поиск внутри открытой базы.
    const searchInput = await screen.findByPlaceholderText(ui.kb.searchPlaceholder);
    fireEvent.change(searchInput, { target: { value: 'поиск' } });
    await waitFor(() => {
      expect(screen.getAllByText('Навигация и единый поиск').length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getByLabelText(ui.common.close));

    // Открываем правую панель «Оглавление и версии», переходим на вкладку версий и смотрим предпросмотр v1.
    fireEvent.click(screen.getByTitle(ui.kb.articlePanel));
    fireEvent.click(screen.getByRole('button', { name: /v1/i }));
    await waitFor(() => {
      expect(screen.getByText(ui.kb.revisionsTitle)).toBeTruthy();
    });
    const revRow = await screen.findByText('Стартовая версия');
    fireEvent.click(revRow);
    await waitFor(() => {
      expect(screen.getByText(new RegExp(ui.kb.revisionPreview))).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: ui.common.close }));

    // Вход в режим редактирования статьи, правка заголовка и сохранение.
    fireEvent.click(screen.getByRole('button', { name: ui.kb.edit }));
    const editTitle = await screen.findByPlaceholderText(ui.kb.titlePlaceholder);
    fireEvent.change(editTitle, { target: { value: 'Добро пожаловать в Nodus (обновлено)' } });
    fireEvent.click(screen.getByRole('button', { name: ui.kb.save }));
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Добро пожаловать в Nodus (обновлено)' }),
      ).toBeTruthy();
    });

    // Копирование ссылки из меню статьи, возврат на вкладку TOC в правой панели и «Показать архив».
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    const headerMore = within(screen.getByRole('banner')).getByRole('button', {
      name: ui.common.rowMenu,
    });
    fireEvent.pointerDown(headerMore, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByText(ui.kb.copyLink));
    fireEvent.click(screen.getAllByRole('button', { name: ui.kb.toc })[0]!);
    const articleEl = document.querySelector('article')!;
    const articleScrollTo = vi.fn();
    articleEl.scrollTo = articleScrollTo;
    const tocBtn = await screen.findByRole('button', { name: /Зачем нужен портал Nodus/i });
    fireEvent.click(tocBtn);
    expect(articleScrollTo).toHaveBeenCalledWith(
      expect.objectContaining({ behavior: 'smooth', top: expect.any(Number) }),
    );

    // Фильтр дерева внутри строки поиска (переключение «Показать архив») и ПКМ-меню по узлу дерева.
    const filterBtn = screen.getByTitle(ui.kb.filterButton);
    fireEvent.pointerDown(filterBtn, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByText(ui.kb.showArchived));
    // Дожидаемся перерисовки дерева после смены фильтра includeArchived.
    await screen.findByRole('button', { name: 'Навигация и единый поиск' });

    // ПКМ по папке открывает контекстное меню (без «Закрепить») и переименовывает папку;
    // одиночный клик сворачивает и снова разворачивает ветку без сброса открытой статьи справа.
    const folderBtn = screen.getAllByRole('button', { name: 'Начало работы' })[0]!;
    fireEvent.contextMenu(folderBtn, { button: 2, clientX: 10, clientY: 10 });
    expect(await screen.findByText(ui.kb.newChildPage)).toBeTruthy();
    expect(screen.queryByText(ui.kb.pinPage)).toBeNull();
    fireEvent.click(screen.getByText(ui.kb.rename));
    const renameInput = await screen.findByPlaceholderText(ui.kb.titlePlaceholder);
    fireEvent.change(renameInput, { target: { value: 'Быстрый старт' } });
    fireEvent.click(screen.getByRole('button', { name: ui.common.save }));
    const renamedFolderBtn = await screen.findByRole('button', { name: 'Быстрый старт' });

    fireEvent.click(renamedFolderBtn);
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Навигация и единый поиск' })).toBeNull();
    });
    fireEvent.click(renamedFolderBtn);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Навигация и единый поиск' })).toBeTruthy();
    });
    // Открытая справа статья при кликах по папке не сбрасывается.
    expect(
      screen.getByRole('heading', { name: 'Добро пожаловать в Nodus (обновлено)' }),
    ).toBeTruthy();

    // Открытие настроек базы знаний через выпадающий переключатель базы в хлебных крошках.
    const spaceSwitcher = screen.getByRole('button', { name: ui.kb.tabSpaces });
    fireEvent.pointerDown(spaceSwitcher, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByText(ui.kb.editSpace));
    await waitFor(() => {
      expect(screen.getByText(ui.kb.spaceDialogEditTitle)).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: ui.common.cancel }));

    // Создание новой статьи через единую кнопку «+» («Создать») в дереве.
    const createTrigger = screen.getByTitle(ui.kb.createItem);
    fireEvent.pointerDown(createTrigger, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByText(ui.kb.newPage));
    const titleInput = await screen.findByPlaceholderText(ui.kb.titlePlaceholder);
    fireEvent.change(titleInput, { target: { value: 'Новая памятка инженера' } });
    fireEvent.click(screen.getByRole('button', { name: ui.common.create }));

    await waitFor(() => {
      expect(navMocks.navigate).toHaveBeenCalledWith(
        expect.objectContaining({ to: '/company/kb/pages/$pageId' }),
      );
    });
  }, 30_000);

  it('перенаправляет прямую ссылку на папку на её первую статью и переключает базы знаний', async () => {
    loginKbAdmin();
    navMocks.params = {
      spaceId: MOCK_KB_GUIDE_SPACE_ID,
      pageId: '00000000-0000-4000-8000-00000000b101',
    };

    renderWithQuery(<KbPage />);
    // Прямой URL папки автоматически переводит на первую неархивную статью внутри неё.
    await waitFor(() => {
      expect(navMocks.navigate).toHaveBeenCalledWith(
        expect.objectContaining({
          to: '/company/kb/pages/$pageId',
          params: { pageId: '00000000-0000-4000-8000-00000000b102' },
        }),
      );
    });

    // Открываем переключатель баз знаний и создаём новую базу знаний из его меню.
    const switcher = screen.getByRole('button', { name: ui.kb.tabSpaces });
    fireEvent.pointerDown(switcher, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByText(ui.kb.createSpace));
    await waitFor(() => {
      expect(screen.getByText(ui.kb.spaceDialogCreateTitle)).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: ui.common.cancel }));

    // Снова открываем переключатель баз знаний и переключаемся на проектную базу:
    // после прогрева дерева и первой статьи переход идёт сразу на /kb/pages/$pageId без промежуточного скачка (#1219).
    fireEvent.pointerDown(switcher, { button: 0, ctrlKey: false });
    const projectSpaceOption = await screen.findByText(/База знаний:/i);
    fireEvent.click(projectSpaceOption);
    await waitFor(() => {
      expect(navMocks.navigate).toHaveBeenCalledWith(
        expect.objectContaining({
          to: '/company/kb/pages/$pageId',
          params: { pageId: '00000000-0000-4000-8000-00000000b401' },
        }),
      );
    });
  });

  it('не мигает и не сбрасывает левое дерево другой базы при первой загрузке статьи (#1215)', async () => {
    loginKbAdmin();
    const projectPageId = '00000000-0000-4000-8000-00000000b401';
    navMocks.params = { spaceId: MOCK_KB_PROJECT_SPACE_ID };

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <KbPage />
      </QueryClientProvider>,
    );

    // Дожидаемся загрузки дерева второй (проектной) базы знаний.
    const treeBtnBefore = (
      await screen.findAllByRole('button', { name: 'Памятка команды проекта' })
    )[0]!;

    // Задерживаем ответ GET /api/v1/kb/pages/:id и симулируем переход на /kb/pages/$pageId без spaceId.
    let releasePage!: () => void;
    const pageGate = new Promise<void>((resolve) => {
      releasePage = resolve;
    });
    server.use(
      http.get(`/api/v1/kb/pages/${projectPageId}`, async ({ request }) => {
        await pageGate;
        // Пробрасываем на базовый MSW-хендлер после снятия задержки.
        server.resetHandlers();
        return fetch(request);
      }),
    );

    navMocks.params = { pageId: projectPageId };
    rerender(
      <QueryClientProvider client={qc}>
        <KbPage />
      </QueryClientProvider>,
    );

    // Пока статья в полёте, левое дерево второй базы НЕ перемонтируется и НЕ прыгает на «Руководство по Nodus».
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Памятка команды проекта' })[0]).toBe(
        treeBtnBefore,
      );
    });
    expect(screen.queryByRole('button', { name: 'Начало работы' })).toBeNull();

    releasePage();
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Памятка команды проекта' })).toBeTruthy();
    });
  });

  it('при холодном открытии прямой ссылки /kb/pages/$pageId не мигает первой базой и блокирует действия на placeholderData (#1215)', async () => {
    loginKbAdmin();
    const projectPageId = '00000000-0000-4000-8000-00000000b401';
    const guidePageId = '00000000-0000-4000-8000-00000000b103';

    // Холодный вход напрямую по URL статьи второй базы (без spaceId в params).
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    server.use(
      http.get(`/api/v1/kb/pages/${projectPageId}`, async ({ request }) => {
        await firstGate;
        server.resetHandlers();
        return fetch(request);
      }),
    );

    navMocks.params = { pageId: projectPageId };
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <KbPage />
      </QueryClientProvider>,
    );

    // Пока directPage грузится, дерево первой корпоративной базы («Начало работы») НЕ подсовывается.
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(screen.queryByRole('button', { name: 'Начало работы' })).toBeNull();

    releaseFirst();
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Памятка команды проекта' })).toBeTruthy();
    });

    // Переходим на другую незакэшированную статью с задержкой: пока показан placeholderData, «Редактировать» заблокирована.
    let releaseSecond!: () => void;
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    server.use(
      http.get(`/api/v1/kb/pages/${guidePageId}`, async ({ request }) => {
        await secondGate;
        server.resetHandlers();
        return fetch(request);
      }),
    );

    navMocks.params = { pageId: guidePageId };
    rerender(
      <QueryClientProvider client={qc}>
        <KbPage />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect((screen.getByRole('button', { name: ui.kb.edit }) as HTMLButtonElement).disabled).toBe(
        true,
      );
    });

    releaseSecond();
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Навигация и единый поиск' })).toBeTruthy();
      expect((screen.getByRole('button', { name: ui.kb.edit }) as HTMLButtonElement).disabled).toBe(
        false,
      );
    });
  });
});
