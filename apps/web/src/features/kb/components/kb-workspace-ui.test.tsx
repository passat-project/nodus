// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Permission, ui } from '@nodus/contracts';

import '../../../shared/custom-fields/mocks/custom-fields-handlers.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { MOCK_KB_GUIDE_SPACE_ID, resetMockKbStore } from '../../../shared/mocks/data/kb.js';
import { kbHandlers } from '../api/mocks/kb-handlers.js';
import { KbPage } from '../pages/kb-page.js';

/**
 * Поведенческие UI-тесты основного экрана `/kb` (`KbPage`, `KbSpaceWorkspace`, `KbTree`,
 * `KbArticleHeader`, `KbRightPanel`, `KbRevisionsPanel`, `KbCreateNodeDialog`) (#1208).
 */
const navMocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  params: {} as { spaceId?: string; pageId?: string },
}));

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navMocks.navigate,
  useParams: () => navMocks.params,
}));

const server = setupServer(
  ...kbHandlers,
  http.get('/api/v1/directory/roles', () => HttpResponse.json([])),
  http.get('/api/v1/directory/departments/tree', () => HttpResponse.json([])),
  http.get('/api/v1/directory/users', () => HttpResponse.json({ items: [], nextCursor: null })),
);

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

    // Переключение на вкладку «История версий» в правой панели и предпросмотр v1.
    const revBtn = screen.getByTitle(ui.kb.revisions);
    fireEvent.click(revBtn);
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

    // Копирование ссылки, возврат на вкладку TOC, клик по заголовку и «Показать архив».
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    fireEvent.click(screen.getByTitle(ui.kb.copyLink));
    fireEvent.click(screen.getAllByRole('button', { name: ui.kb.toc })[0]!);
    const tocBtn = await screen.findByRole('button', { name: /Зачем нужен портал Nodus/i });
    fireEvent.click(tocBtn);
    fireEvent.click(screen.getByRole('switch'));

    // Открытие настроек базы знаний через кнопку шестерёнки.
    fireEvent.click(screen.getByTitle(ui.kb.editSpace));
    await waitFor(() => {
      expect(screen.getByText(ui.kb.spaceDialogEditTitle)).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: ui.common.cancel }));

    // Создание новой статьи через кнопку «+» в дереве.
    fireEvent.click(screen.getByTitle(ui.kb.newPage));
    const titleInput = await screen.findByPlaceholderText(ui.kb.titlePlaceholder);
    fireEvent.change(titleInput, { target: { value: 'Новая памятка инженера' } });
    fireEvent.click(screen.getByRole('button', { name: ui.common.create }));

    await waitFor(() => {
      expect(navMocks.navigate).toHaveBeenCalledWith(
        expect.objectContaining({ to: '/kb/pages/$pageId' }),
      );
    });
  });

  it('показывает заглушку для папки и экран обзора при выборе базы без открытой статьи', async () => {
    useAuthStore.setState({
      user: {
        id: '00000000-0000-4000-8000-000000000001',
        displayName: 'Администратор',
        email: 'admin@nodus.by',
        permissions: [Permission.KB_SPACE_CREATE, Permission.KB_MANAGE_ALL],
        modules: ['kb'],
      } as never,
    });
    navMocks.params = {
      spaceId: MOCK_KB_GUIDE_SPACE_ID,
      pageId: '00000000-0000-4000-8000-00000000b101',
    };

    renderWithQuery(<KbPage />);
    await waitFor(() => {
      expect(screen.getByText(ui.kb.folderEmptyBody)).toBeTruthy();
    });

    // Переключаем на кнопку создания новой базы знаний в шапке дерева.
    fireEvent.click(screen.getByRole('button', { name: ui.kb.createSpace }));
    await waitFor(() => {
      expect(screen.getByText(ui.kb.spaceDialogCreateTitle)).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: ui.common.cancel }));

    // Открываем выпадающий переключатель баз знаний (KbSpaceSwitcher) и переключаемся на проектную базу.
    const switcher = screen.getByRole('button', { name: ui.kb.tabSpaces });
    fireEvent.pointerDown(switcher, { button: 0, ctrlKey: false });
    const projectSpaceOption = await screen.findByText(/База знаний:/i);
    fireEvent.click(projectSpaceOption);
    await waitFor(() => {
      expect(navMocks.navigate).toHaveBeenCalledWith(
        expect.objectContaining({ to: '/kb/spaces/$spaceId' }),
      );
    });
  });
});
