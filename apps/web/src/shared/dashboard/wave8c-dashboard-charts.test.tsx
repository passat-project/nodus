// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { ui, type DashboardDocumentV2 } from '@nodus/contracts';

const { echartsInitMock } = vi.hoisted(() => ({ echartsInitMock: vi.fn() }));
vi.mock('../charts/echarts-runtime.js', () => ({
  echarts: {
    init: (...args: unknown[]) => echartsInitMock(...args),
  },
}));

import { useAuthStore } from '../auth-store.js';
import { resetSessionState } from '../session-reset.js';
import { EChartsCanvas, normalizeCssColor } from '../charts/echarts-canvas.js';
import {
  clearDashboardDraft,
  loadDashboardDraft,
  saveDashboardDraft,
} from './model/dashboard-editor-draft.js';
import { useDashboardEditor } from './model/use-dashboard-editor.js';
import { buildChartOption } from './widgets/chart-options.js';
import { ChartWidget } from './widgets/chart-widget.js';

/** Базовый пустой документ дашборда v2 для тестов черновиков и прав редактора. */
const EMPTY_DOC: DashboardDocumentV2 = {
  schemaVersion: 2,
  defaults: { period: '30d' },
  layoutSettings: { widthMode: 'standard' },
  globalFilters: [],
  pages: [{ id: 'p-1', title: 'Основная', widgets: [] }],
};

/** Тестовая палитра темы для `buildChartOption`. */
const PALETTE = {
  charts: ['#4b57c8', '#2a8f6f', '#c98520', '#7e4eb3', '#2383a8', '#c65d3b'] as const,
  foreground: '#16233a',
  muted: '#f1f3f5',
  mutedForeground: '#6b7280',
  border: '#e5e7eb',
  popover: '#fbfaf8',
  popoverForeground: '#16233a',
  card: '#fbfaf8',
  fontFamily: 'Onest',
};

/** Проверки черновиков дашбордов и графиков ECharts (W12-11, W12-18..W12-20). */
describe('dashboard drafts & ECharts hardening (W12-11, W12-18..W12-20)', () => {
  beforeEach(() => {
    sessionStorage.clear();
    echartsInitMock.mockReset();
  });

  afterEach(() => {
    cleanup();
    useAuthStore.setState({ user: null });
    vi.restoreAllMocks();
  });

  it('W12-11: черновики изолированы по userId, очищаются при resetSessionState и не открываются при canEdit=false', () => {
    useAuthStore.setState({ user: { id: 'user-a' } as never });
    saveDashboardDraft('rep-1', { draft: EMPTY_DOC, past: [], future: [] }, 2);
    expect(loadDashboardDraft('rep-1')).not.toBeNull();

    // Пользователь B не видит черновик пользователя A.
    useAuthStore.setState({ user: { id: 'user-b' } as never });
    expect(loadDashboardDraft('rep-1')).toBeNull();

    // При canEdit=false редактор не восстанавливает черновик и игнорирует enterEdit.
    useAuthStore.setState({ user: { id: 'user-a' } as never });
    const { result } = renderHook(() => useDashboardEditor('rep-1', EMPTY_DOC, 2, false));
    expect(result.current.isEditing).toBe(false);
    act(() => result.current.enterEdit());
    expect(result.current.isEditing).toBe(false);

    // При динамическом переключении canEdit: true -> false -> true черновик снова восстанавливается.
    const dynamicHook = renderHook(
      ({ canEdit }: { canEdit: boolean }) => useDashboardEditor('rep-1', EMPTY_DOC, 2, canEdit),
      { initialProps: { canEdit: true } },
    );
    expect(dynamicHook.result.current.isEditing).toBe(true);
    dynamicHook.rerender({ canEdit: false });
    expect(dynamicHook.result.current.isEditing).toBe(false);
    dynamicHook.rerender({ canEdit: true });
    expect(dynamicHook.result.current.isEditing).toBe(true);

    // clearDashboardDraft чистит и составной ключ проектной вкладки `<projectId>:<reportId>`.
    saveDashboardDraft('proj-42:rep-1', { draft: EMPTY_DOC, past: [], future: [] }, 2);
    clearDashboardDraft('rep-1');
    expect(loadDashboardDraft('rep-1')).toBeNull();
    expect(loadDashboardDraft('proj-42:rep-1')).toBeNull();

    // Сброс сессии удаляет все черновики из sessionStorage.
    saveDashboardDraft('rep-2', { draft: EMPTY_DOC, past: [], future: [] }, 2);
    resetSessionState('user-a');
    expect(loadDashboardDraft('rep-2')).toBeNull();
  });

  it('W12-18: normalizeCssColor преобразует CSS Color 4 в rgba и heatmap использует palette.muted', () => {
    expect(normalizeCssColor('rgb(75 87 200 / 0.5)')).toBe('rgba(75, 87, 200, 0.5)');
    expect(normalizeCssColor('rgb(75 87 200 / 50%)')).toBe('rgba(75, 87, 200, 0.5)');
    expect(normalizeCssColor('rgb(75 87 200)')).toBe('rgb(75, 87, 200)');
    expect(normalizeCssColor('#4b57c8')).toBe('#4b57c8');

    const opt = buildChartOption({
      chartType: 'heatmap',
      tone: 'chart-1',
      points: [{ key: 'p1', label: 'Янв', value: 5 }],
      unit: '',
      canCrossFilter: false,
      activeKey: null,
      palette: PALETTE,
    }) as { visualMap?: { inRange?: { color?: string[] } } };
    expect(opt.visualMap?.inRange?.color).toEqual([PALETTE.muted, PALETTE.charts[0]]);
  });

  it('W12-19: treemap передаёт pointKey, а ChartWidget корректно обрабатывает treemap и heatmap клики', async () => {
    const handlers: Record<string, (params: unknown) => void> = {};
    const fakeInstance = {
      on: vi.fn((event: string, cb: (params: unknown) => void) => {
        handlers[event] = cb;
      }),
      setOption: vi.fn(),
      dispatchAction: vi.fn(),
      resize: vi.fn(),
      dispose: vi.fn(),
    };
    echartsInitMock.mockReturnValue(fakeInstance);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as never);

    const onDrilldown = vi.fn();
    const { rerender } = render(
      <ChartWidget
        widget={
          {
            id: 'w-tree',
            kind: 'chart',
            title: 'Карта долей',
            chartType: 'treemap',
            tone: 'chart-1',
            dataMode: 'preset',
            metric: 'tasks_by_status',
            period: '30d',
            layout: { x: 0, y: 0, w: 6, h: 4 },
          } as never
        }
        data={{
          kind: 'chart',
          points: [
            { key: 'k-alpha', label: 'Альфа', value: 10 },
            { key: 'k-beta', label: 'Бета', value: 20 },
          ],
        }}
        onDrilldownPoint={onDrilldown}
      />,
    );

    await waitFor(() => expect(handlers.dblclick).toBeDefined());
    // Имитируем сдвиг dataIndex=2 (корневой узел занял 0), но правильный pointKey = k-beta.
    handlers.dblclick?.({ dataIndex: 2, data: { name: 'Бета', pointKey: 'k-beta' } });
    expect(onDrilldown).toHaveBeenCalledWith('k-beta', 'Бета', undefined);

    onDrilldown.mockClear();
    rerender(
      <ChartWidget
        widget={
          {
            id: 'w-hm',
            kind: 'chart',
            title: 'Тепловая',
            chartType: 'heatmap',
            tone: 'chart-1',
            dataMode: 'preset',
            metric: 'tasks_by_status',
            period: '30d',
            layout: { x: 0, y: 0, w: 6, h: 4 },
          } as never
        }
        data={{
          kind: 'chart',
          points: [
            { key: 'x-0', label: 'Отдел А', value: 3 },
            { key: 'x-1', label: 'Отдел Б', value: 7 },
          ],
          series: [
            { key: 's-0', label: 'Открыта', values: [3, 4] },
            { key: 's-1', label: 'Закрыта', values: [1, 7] },
          ],
          heatmap: {
            xLabels: ['Отдел А', 'Отдел Б'],
            yLabels: ['Открыта', 'Закрыта'],
            cells: [[1, 1, 7]],
          },
        }}
        onDrilldownPoint={onDrilldown}
      />,
    );

    await waitFor(() => expect(handlers.dblclick).toBeDefined());
    handlers.dblclick?.({ dataIndex: 99, value: [1, 1, 7] });
    expect(onDrilldown).toHaveBeenCalledWith('x-1', 'Отдел Б', 's-1');
  });

  it('W12-20: при сбое инициализации EChartsCanvas показывает ошибку с кнопкой «Повторить» и восстанавливается', async () => {
    const fakeInstance = {
      on: vi.fn(),
      setOption: vi.fn(),
      dispatchAction: vi.fn(),
      resize: vi.fn(),
      dispose: vi.fn(),
    };
    echartsInitMock
      .mockImplementationOnce(() => {
        throw new Error('chunk init failed');
      })
      .mockImplementationOnce(() => fakeInstance);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as never);

    render(<EChartsCanvas option={{}} ariaLabel="Тестовый график" />);

    const retryBtn = await screen.findByRole('button', { name: ui.home.dashboard.retry });
    expect(screen.getByText(ui.reports.labels.chartLoadError)).toBeTruthy();

    fireEvent.click(retryBtn);
    await waitFor(() => expect(fakeInstance.setOption).toHaveBeenCalled());
  });
});
