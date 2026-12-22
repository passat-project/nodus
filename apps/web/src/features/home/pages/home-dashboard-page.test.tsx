// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  DASHBOARD_METRIC_CATALOG,
  ErrorCode,
  Permission,
  defaultHomeDashboardDocument,
  ui,
  type DashboardResponse,
  type DashboardSourcesResponse,
} from '@nodus/contracts';

import { ApiError } from '../../../shared/api-client.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { HomeDashboardPage } from './home-dashboard-page.js';

const mockApi = vi.fn();

vi.mock('../../../shared/api-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../shared/api-client.js')>();
  return {
    ...actual,
    api: (...args: unknown[]) => mockApi(...args),
  };
});

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
}));

// Стаб ResizeObserver для Apache ECharts в jsdom.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = ResizeObserverStub;

/** Создаёт базовый ответ дашборда и настраивает mockApi. */
function setupMockApi(options?: { saveConflict?: boolean }) {
  const dashboard: DashboardResponse = {
    scope: 'home',
    scopeId: 'default',
    revision: 1,
    isDefault: true,
    updatedAt: '2026-12-02T10:00:00.000Z',
    document: defaultHomeDashboardDocument(),
  };
  const sources: DashboardSourcesResponse = {
    enabledSources: ['tasks', 'projects', 'correspondence', 'directory', 'absences', 'chat'],
    metrics: [...DASHBOARD_METRIC_CATALOG],
    openChannels: [
      { id: '00000000-0000-4000-8000-00000000c001', title: 'Новости', memberCount: 50 },
    ],
  };

  mockApi.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
    if (path === '/home/dashboard' && (!init?.method || init.method === 'GET')) {
      return dashboard;
    }
    if (path === '/home/dashboard' && init?.method === 'PUT') {
      if (options?.saveConflict) {
        throw new ApiError(ErrorCode.HOME_DASHBOARD_REVISION_CONFLICT, 'Conflict', 409);
      }
      const body = init.body as { document: DashboardResponse['document'] };
      return { ...dashboard, revision: 2, isDefault: false, document: body.document };
    }
    if (path === '/home/dashboard/reset') {
      return { ...dashboard, revision: 3, isDefault: true };
    }
    if (path === '/home/sources') {
      return sources;
    }
    if (path === '/home/widgets/query') {
      return { status: 'empty', generatedAt: '2026-12-02T10:00:00.000Z', data: null };
    }
    return {};
  });
}

/** Рендер HomeDashboardPage в чистом QueryClientProvider. */
function renderPage() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <HomeDashboardPage />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  mockApi.mockReset();
  useAuthStore.setState({ user: null });
  // #1538: черновик редактора живёт в sessionStorage — тестам нужна чистота.
  sessionStorage.clear();
});

/** Интеграционные тесты страницы Главной (#1201): 2 актёра (RBAC `home.manage`), Edit/Catalog/Inspector, 409. */
describe('HomeDashboardPage (#1201)', () => {
  it('обычный сотрудник без home.manage видит дашборд и период, но не видит кнопку «Настроить»', async () => {
    useAuthStore.setState({
      user: { id: 'u1', displayName: 'Сотрудник', email: 'u@nodus.by', permissions: [] },
    });
    setupMockApi();
    renderPage();

    await waitFor(() => {
      expect(screen.getAllByText(ui.home.dashboard.periods['30d']).length).toBeGreaterThan(0);
    });
    expect(screen.queryByRole('button', { name: ui.home.dashboard.editButton })).toBeNull();
  });

  it('редактор с home.manage входит в режим настройки, добавляет виджет, правит заголовок и сохраняет', async () => {
    useAuthStore.setState({
      user: {
        id: 'u2',
        displayName: 'Администратор',
        email: 'a@nodus.by',
        permissions: [Permission.HOME_MANAGE],
      },
    });
    setupMockApi();
    renderPage();

    const editBtn = await screen.findByRole('button', { name: ui.home.dashboard.editButton });
    fireEvent.click(editBtn);

    expect(screen.getByRole('button', { name: ui.home.dashboard.addWidget })).toBeTruthy();

    // Открываем каталог и добавляем баннер
    fireEvent.click(screen.getByRole('button', { name: ui.home.dashboard.addWidget }));
    const bannerBtn = await screen.findByText(ui.home.dashboard.catalog.kinds.banner.name);
    fireEvent.click(bannerBtn);

    // Инспектор открыт для нового баннера — меняем заголовок
    const titleInput = (await screen.findByDisplayValue('Важное объявление')) as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: 'Новый квартал' } });
    expect(titleInput.value).toBe('Новый квартал');

    // Сохраняем
    fireEvent.click(screen.getByRole('button', { name: ui.home.dashboard.save }));
    await waitFor(() => {
      expect(mockApi).toHaveBeenCalledWith(
        '/home/dashboard',
        expect.objectContaining({ method: 'PUT' }),
      );
    });
  });

  it('показывает диалог конфликта при 409 HOME_DASHBOARD_REVISION_CONFLICT', async () => {
    useAuthStore.setState({
      user: {
        id: 'u2',
        displayName: 'Администратор',
        email: 'a@nodus.by',
        permissions: [Permission.HOME_MANAGE],
      },
    });
    setupMockApi({ saveConflict: true });
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: ui.home.dashboard.editButton }));
    fireEvent.click(screen.getByRole('button', { name: ui.home.dashboard.save }));

    await waitFor(() => {
      expect(screen.getByText(ui.home.dashboard.conflictTitle)).toBeTruthy();
    });
  });

  it('адаптирует полотно под широкий экран (Стандартная ↔ Во всю ширину), ноутбук (compact) и узкое окно (stack)', async () => {
    window.localStorage.removeItem('nodus-dashboard-width-override-v1');
    window.localStorage.removeItem('nodus-dashboard-width-override-v1:u1');
    const desc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    let mockedWidth = 2600;
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get: () => mockedWidth,
    });
    try {
      useAuthStore.setState({
        user: { id: 'u1', displayName: 'Сотрудник', email: 'u@nodus.by', permissions: [] },
      });
      setupMockApi();
      const { container, unmount } = renderPage();

      // На 2600px единая 12-колоночная сетка (режим dual удалён) и переключение ширины доступно в меню `...`.
      await waitFor(() => {
        expect(container.querySelector('[data-dashboard-layout="grid"]')).toBeTruthy();
      });
      const menuBtn = screen.getByRole('button', { name: ui.reports.aria.reportMenu });
      fireEvent.pointerDown(menuBtn);
      fireEvent.click(await screen.findByRole('menuitem', { name: ui.reports.header.widthFull }));
      expect(window.localStorage.getItem('nodus-dashboard-width-override-v1:u1')).toBe('full');

      fireEvent.pointerDown(menuBtn);
      fireEvent.click(
        await screen.findByRole('menuitem', { name: ui.reports.header.widthStandard }),
      );
      expect(window.localStorage.getItem('nodus-dashboard-width-override-v1:u1')).toBe('standard');
      unmount();

      // На ноутбуке (1000px) включается компактный режим (4 KPI → 2×2).
      mockedWidth = 1000;
      const laptop = renderPage();
      await waitFor(() => {
        expect(laptop.container.querySelector('[data-dashboard-layout="compact"]')).toBeTruthy();
      });
      laptop.unmount();

      // На узком окне (600px) сетка складывается в одну вертикальную колонку (stack).
      mockedWidth = 600;
      const narrow = renderPage();
      await waitFor(() => {
        expect(narrow.container.querySelector('[data-dashboard-layout="stack"]')).toBeTruthy();
      });
      expect(screen.queryByRole('button', { name: ui.reports.header.widthFull })).toBeNull();
    } finally {
      window.localStorage.removeItem('nodus-dashboard-width-override-v1');
      window.localStorage.removeItem('nodus-dashboard-width-override-v1:u1');
      if (desc) Object.defineProperty(HTMLElement.prototype, 'clientWidth', desc);
      else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    }
  });
});
