// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ui, type ReportDetail, type ReportSummary } from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  apiBlob: vi.fn(),
  apiUpload: vi.fn(),
  reportsAvailable: true,
  navigate: vi.fn(),
}));

vi.mock('../api-client.js', () => ({
  api: (...args: unknown[]) => mocks.api(...args),
  apiBlob: (...args: unknown[]) => mocks.apiBlob(...args),
  apiUpload: (...args: unknown[]) => mocks.apiUpload(...args),
}));

vi.mock('../api/reports-available.js', () => ({
  reportsAvailable: () => mocks.reportsAvailable,
}));

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mocks.navigate,
}));

import { CardReportTabBody, useProjectReportOptions } from './card-report-tab.js';

beforeAll(() => {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = ResizeObserverStub;
});

beforeEach(() => {
  // #1538: черновик редактора живёт в sessionStorage — тестам нужна чистота.
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  mocks.api.mockReset();
  mocks.apiBlob.mockReset();
  mocks.apiUpload.mockReset();
  mocks.reportsAvailable = true;
});

function createQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function createWrapper(qc: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  };
}

const REPORT_ID = '00000000-0000-4000-8000-00000000rp10';
const PROJECT_ID = '00000000-0000-4000-8000-00000000pr10';

function makeReportDetail(overrides: Partial<ReportDetail> = {}): ReportDetail {
  return {
    id: REPORT_ID,
    section: 'project',
    scopeKind: 'project',
    projectId: PROJECT_ID,
    portfolioId: null,
    folderId: null,
    ownerId: 'u-1',
    title: 'Отчёт объекта',
    description: null,
    icon: 'chart',
    isSystem: false,
    isFavorite: false,
    sharedWithMe: false,
    canEdit: true,
    canShare: false,
    canDelete: false,
    updatedAt: '2026-12-12T10:00:00.000Z',
    revision: 2,
    document: {
      schemaVersion: 2,
      layoutSettings: { widthMode: 'standard' },
      defaults: { period: '30d' },
      globalFilters: [],
      pages: [{ id: 'main', title: 'Основная', widgets: [] }],
    },
    ...overrides,
  };
}

/** Тесты вкладки отчёта внутри карточки проекта (`CardReportTabBody` и `useProjectReportOptions`). */
describe('card-report-tab', () => {
  it('показывает спиннер во время загрузки отчёта', () => {
    mocks.api.mockImplementation(() => new Promise(() => {}));
    const qc = createQueryClient();

    render(<CardReportTabBody reportId={REPORT_ID} projectId={PROJECT_ID} />, {
      wrapper: createWrapper(qc),
    });

    expect(screen.getByRole('status')).toBeTruthy();
  });

  it('показывает пустое состояние ошибки при сбое загрузки или недоступном модуле', async () => {
    mocks.api.mockRejectedValue(new Error('403 Forbidden'));
    const qc = createQueryClient();

    const { rerender } = render(<CardReportTabBody reportId={REPORT_ID} projectId={PROJECT_ID} />, {
      wrapper: createWrapper(qc),
    });

    await waitFor(() => {
      expect(screen.getByText(ui.cardSourceTabs.reportUnavailable)).toBeTruthy();
    });

    mocks.reportsAvailable = false;
    const qcDisabled = createQueryClient();
    rerender(
      <QueryClientProvider client={qcDisabled}>
        <CardReportTabBody reportId={REPORT_ID} projectId={PROJECT_ID} />
      </QueryClientProvider>,
    );
    expect(screen.getByText(ui.cardSourceTabs.reportUnavailable)).toBeTruthy();
  });

  it('рендерит DashboardCanvas с правом редактирования для собственного отчёта проекта', async () => {
    const detail = makeReportDetail({ canEdit: true });
    mocks.api.mockImplementation(async (path: string) => {
      if (path === `/reports/${REPORT_ID}`) return detail;
      if (path === '/home/sources') return { enabledSources: [], metrics: [], openChannels: [] };
      if (path === '/reports/builder/schema') return { entities: [], registries: [] };
      return {};
    });

    render(<CardReportTabBody reportId={REPORT_ID} projectId={PROJECT_ID} />, {
      wrapper: createWrapper(createQueryClient()),
    });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: ui.home.dashboard.editButton })).toBeTruthy();
    });
    expect(mocks.api).toHaveBeenCalledWith('/home/sources', expect.anything());
    expect(mocks.api).toHaveBeenCalledWith('/reports/builder/schema', expect.anything());
  });

  it('скрывает редактирование и не грузит справочники конструктора при canEditOwnProjectReport = false', async () => {
    const detail = makeReportDetail({ section: 'templates', projectId: null, canEdit: true });
    mocks.api.mockResolvedValue(detail);

    render(<CardReportTabBody reportId={REPORT_ID} projectId={PROJECT_ID} />, {
      wrapper: createWrapper(createQueryClient()),
    });

    await waitFor(() => {
      expect(screen.getByText(ui.home.dashboard.emptyCanvasTitle)).toBeTruthy();
    });
    expect(screen.queryByRole('button', { name: ui.home.dashboard.editButton })).toBeNull();
    expect(mocks.api).not.toHaveBeenCalledWith('/home/sources', expect.anything());
    expect(mocks.api).not.toHaveBeenCalledWith('/reports/builder/schema', expect.anything());
  });

  it('useProjectReportOptions загружает проектные отчёты только когда модуль доступен', async () => {
    const items = [{ id: REPORT_ID, title: 'Шаблон объекта' }] as ReportSummary[];
    mocks.api.mockResolvedValue({ items });

    const { result } = renderHook(() => useProjectReportOptions(true), {
      wrapper: createWrapper(createQueryClient()),
    });

    await waitFor(() => {
      expect(result.current.data).toEqual(items);
    });
    expect(mocks.api).toHaveBeenCalledWith('/reports?scopeKind=project', expect.anything());

    mocks.api.mockClear();
    mocks.reportsAvailable = false;
    const { result: disabledResult } = renderHook(() => useProjectReportOptions(true), {
      wrapper: createWrapper(createQueryClient()),
    });
    expect(disabledResult.current.fetchStatus).toBe('idle');
    expect(mocks.api).not.toHaveBeenCalled();
  });
});
