// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  Permission,
  storageFilesResponseSchema,
  storageOverviewResponseSchema,
  ui,
} from '@nodus/contracts';

import { useAuthStore } from '../../../shared/auth-store.js';
import { viewsHandlers } from '../../../shared/views/list-ext/mocks/views-handlers.js';
import { resetStorageMockState, storageHandlers } from '../api/mocks/storage-handlers.js';
import { buildMockOverview, storageMockWorld } from '../api/mocks/storage-mock-state.js';
import { StorageSection } from './storage-section.js';

const { search, navigate } = vi.hoisted(() => ({
  search: { current: { tab: 'storage', section: 'files' } as Record<string, unknown> },
  navigate: vi.fn(
    (opts: { search?: (prev: Record<string, unknown>) => Record<string, unknown> }) => {
      if (typeof opts.search === 'function') {
        search.current = opts.search(search.current);
      }
    },
  ),
}));

vi.mock('@tanstack/react-router', () => ({
  useSearch: () => search.current,
  useNavigate: () => navigate,
}));

const server = setupServer(...storageHandlers, ...viewsHandlers);

beforeAll(() => {
  // jsdom не реализует ResizeObserver/IntersectionObserver, нужные DataTable и EChartsCanvas.
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
  if (typeof globalThis.IntersectionObserver === 'undefined') {
    globalThis.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
      root = null;
      rootMargin = '';
      thresholds = [];
    } as unknown as typeof IntersectionObserver;
  }
  server.listen({ onUnhandledRequest: 'error' });
});
afterAll(() => server.close());

afterEach(() => {
  cleanup();
  localStorage.clear();
  server.resetHandlers();
  resetStorageMockState();
  search.current = { tab: 'storage', section: 'files' };
  navigate.mockClear();
  useAuthStore.setState({ user: null });
});

function renderStorage(section: 'files' | 'users' | 'direct' | 'trash' | 'cleanup' = 'files') {
  search.current = { tab: 'storage', section };
  useAuthStore.setState({
    user: {
      id: '55000000-0000-4000-8000-000000000001',
      email: 'admin@example.com',
      displayName: 'Администратор',
      permissions: [Permission.PORTAL_SETTINGS_MANAGE],
    } as never,
  });
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <StorageSection />
    </QueryClientProvider>,
  );
}

describe('StorageSection (#1238)', () => {
  it('рендерит KPI, графики, реестр файлов и помечает официальные письма замком без чекбокса', async () => {
    renderStorage('files');

    await waitFor(() => {
      expect(screen.getByText('Облёт_площадки_Беларуськалий_4K.mp4')).toBeTruthy();
    });

    expect(screen.getByText(ui.portalSettings.storage.kpi.diskTitle)).toBeTruthy();
    expect(screen.getByText(ui.portalSettings.storage.kpi.siloTitle)).toBeTruthy();
    expect(screen.getByText(ui.portalSettings.storage.kpi.dbTitle)).toBeTruthy();
    expect(
      screen.getAllByText(ui.portalSettings.storage.badges.officialLocked).length,
    ).toBeGreaterThan(0);

    // Официальное письмо не должно иметь чекбокса выбора в своей строке.
    const letterTitle = screen.getByText('Вх-2026-118_Заключение_Госстройэкспертизы.pdf');
    const letterRow = letterTitle.closest('[role="row"]') as HTMLElement;
    expect(letterRow.querySelector('[role="checkbox"]')).toBeNull();

    // Обычный файл личного чата имеет чекбокс выбора.
    const videoTitle = screen.getByText('Облёт_площадки_Беларуськалий_4K.mp4');
    const videoRow = videoTitle.closest('[role="row"]') as HTMLElement;
    expect(videoRow.querySelector('[role="checkbox"]')).not.toBeNull();
  });

  it('раздел «По сотрудникам» показывает личные чаты и объёмы', async () => {
    renderStorage('users');
    await waitFor(() => {
      expect(screen.getByText('Ковалёв Дмитрий')).toBeTruthy();
    });
    expect(screen.getByText('Морозов Артём')).toBeTruthy();
  });

  it('раздел «Корзина» показывает удалённые файлы и кнопку «Очистить корзину»', async () => {
    renderStorage('trash');
    await waitFor(() => {
      expect(screen.getByText('Черновой_ролик_квадрокоптер_дубль1.mp4')).toBeTruthy();
    });
    expect(
      screen.getByRole('button', { name: ui.portalSettings.storage.toolbar.emptyTrash }),
    ).toBeTruthy();
  });

  it('раздел «Уборка» рендерит 4 сценария уборки и распределение PostgreSQL', async () => {
    renderStorage('cleanup');
    await waitFor(() => {
      expect(screen.getByText(ui.portalSettings.storage.cleanup.oldVersionsTitle)).toBeTruthy();
    });
    expect(screen.getByText(ui.portalSettings.storage.cleanup.s3OrphansTitle)).toBeTruthy();
    expect(screen.getByText(ui.portalSettings.storage.dbGroups.search)).toBeTruthy();
  });

  it('сворачивает и разворачивает верхние графики', async () => {
    renderStorage('files');
    await waitFor(() => {
      expect(screen.getByText(ui.portalSettings.storage.charts.bySourceTitle)).toBeTruthy();
    });
    fireEvent.click(
      screen.getByRole('button', { name: ui.portalSettings.storage.toolbar.hideCharts }),
    );
    expect(screen.queryByText(ui.portalSettings.storage.charts.bySourceTitle)).toBeNull();
    expect(
      screen.getByRole('button', { name: ui.portalSettings.storage.toolbar.showCharts }),
    ).toBeTruthy();
  });

  it('отправляет выбранный файл в корзину через BulkIsland и диалог подтверждения', async () => {
    renderStorage('files');
    await waitFor(() => {
      expect(screen.getByText('Облёт_площадки_Беларуськалий_4K.mp4')).toBeTruthy();
    });

    const videoRow = screen
      .getByText('Облёт_площадки_Беларуськалий_4K.mp4')
      .closest('[role="row"]') as HTMLElement;
    const checkbox = videoRow.querySelector('[role="checkbox"]') as HTMLElement;
    fireEvent.click(checkbox);

    const trashButtons = await screen.findAllByRole('button', {
      name: ui.portalSettings.storage.actions.moveToTrash,
    });
    fireEvent.click(trashButtons[0]!);

    await waitFor(() => {
      expect(screen.getByText(ui.portalSettings.storage.dialogs.trashTitle)).toBeTruthy();
    });
    const confirmButtons = screen.getAllByRole('button', {
      name: ui.portalSettings.storage.actions.moveToTrash,
    });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]!);

    await waitFor(() => {
      expect(screen.queryByText('Облёт_площадки_Беларуськалий_4K.mp4')).toBeNull();
    });
  });

  it('в разделе «Уборка» сканирует сирот бакета SILO и показывает найденный объём', async () => {
    renderStorage('cleanup');
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: ui.portalSettings.storage.actions.scanSilo }),
      ).toBeTruthy();
    });

    fireEvent.click(
      screen.getByRole('button', { name: ui.portalSettings.storage.actions.scanSilo }),
    );

    await waitFor(() => {
      expect(
        screen.getByText(new RegExp(ui.portalSettings.storage.cleanup.s3LastScan, 'i')),
      ).toBeTruthy();
    });
  });

  it('открывает сводку SILO по клику на карточку, группирует общие файлы в 1 строку и валидирует моки (#1504)', async () => {
    // Инварианты моков MSW соответствуют новым контрактам CAS.
    const overview = storageOverviewResponseSchema.parse(buildMockOverview());
    expect(overview.silo.logicalBytes).toBeGreaterThan(overview.silo.totalBytes);
    expect(overview.silo.savedBytes).toBe(overview.silo.logicalBytes - overview.silo.totalBytes);
    expect(overview.silo.savedPercent).toBeGreaterThan(0);
    expect(overview.silo.topSavedFiles.length).toBeGreaterThan(0);
    const filesParsed = storageFilesResponseSchema.parse({
      items: storageMockWorld.files,
      nextCursor: null,
      totalCount: storageMockWorld.files.length,
      totalBytes: storageMockWorld.files.reduce((s, f) => s + f.totalBytes, 0),
    });
    expect(filesParsed.items.some((f) => f.copyCount >= 2)).toBe(true);

    renderStorage('files');
    await waitFor(() => {
      expect(screen.getAllByText(/· 2 места/).length).toBeGreaterThanOrEqual(1);
    });

    // Клик по карточке «Файлы SILO» открывает окно подробной статистики экономии и состава SILO.
    const siloCard = screen.getByText(ui.portalSettings.storage.kpi.siloTitle).closest('button')!;
    fireEvent.click(siloCard);
    await waitFor(() => {
      expect(screen.getByText(ui.portalSettings.storage.dialogs.siloStatsTitle)).toBeTruthy();
      expect(screen.getByText(ui.portalSettings.storage.dialogs.siloTopSavedTitle)).toBeTruthy();
    });

    // Клик по файлу из топа экономии переходит в «Сведения о файле» с таблицей всех мест загрузки.
    const topFile = overview.silo.topSavedFiles[0]!;
    const topButtons = screen.getAllByText(topFile.name);
    fireEvent.click(topButtons[topButtons.length - 1]!.closest('button')!);
    await waitFor(() => {
      expect(screen.getByText(ui.portalSettings.storage.dialogs.detailsFirstLoaded)).toBeTruthy();
      expect(screen.getByText(ui.portalSettings.storage.dialogs.detailsUsageNameCol)).toBeTruthy();
    });
  });

  it('в диалоге «Очистить корзину» показывает пояснение про общие копии и формулировку «до X» (#1504)', async () => {
    renderStorage('trash');
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: ui.portalSettings.storage.toolbar.emptyTrash }),
      ).toBeTruthy();
    });
    fireEvent.click(
      screen.getByRole('button', { name: ui.portalSettings.storage.toolbar.emptyTrash }),
    );
    await waitFor(() => {
      expect(screen.getByText(ui.portalSettings.storage.dialogs.sharedDedupNote)).toBeTruthy();
    });
  });
});
