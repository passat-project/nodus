/* eslint-disable nodus-internal/max-lines-warn -- набор unit-тестов страницы «Задачи»: серверный поиск, per-type виды, URL-синхронизация и защита от чужих маршрутов (#956, #1925, #1970) */
// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILTIN_TASK_RECENT_14D_TREE, ui } from '@nodus/contracts';

import { TasksPage } from './tasks-page.js';

/**
 * #956: строка инструментов страницы «Задачи» ищет на сервере. Debounced
 * запрос обязан дойти до обоих видов (журнал и «Мой план») — иначе фильтр
 * снова ограничится загруженной страницей/колонками.
 */

const {
  listProps,
  extTableProps,
  kanbanProps,
  toolbarProps,
  workspaceCalls,
  stagesCalls,
  countersState,
  viewState,
  toolbar,
  widthState,
  extState,
  navigateMock,
  exportCsvMock,
} = vi.hoisted(() => ({
  listProps: { current: null as Record<string, unknown> | null },
  extTableProps: { current: null as Record<string, unknown> | null },
  kanbanProps: { current: null as Record<string, unknown> | null },
  toolbarProps: { current: null as Record<string, unknown> | null },
  workspaceCalls: [] as Record<string, unknown>[],
  stagesCalls: [] as Record<string, unknown>[],
  countersState: { data: undefined as { actionRequired: number; overdue: number } | undefined },
  viewState: {
    pathname: '/tasks',
    view: 'list',
    type: undefined as string | undefined,
    mode: undefined as string | undefined,
    role: undefined as string | undefined,
    q: undefined as string | undefined,
  },
  widthState: { width: 1600 },
  extState: {
    group: undefined as { field: string } | undefined,
    totals: [] as { fn: string; field?: string }[],
  },
  navigateMock: vi.fn(),
  exportCsvMock: vi.fn(),
  toolbar: {
    query: 'Смета',
    filters: {} as Record<string, unknown>,
    activeBuiltinId: null as string | null,
    activeViewId: null as string | null,
    advancedTree: null as unknown,
    isUserTouched: false,
    hasComplexTree: false,
    setQuery: vi.fn(),
    setFilter: vi.fn(),
    setFilters: vi.fn(),
    resetAll: vi.fn(),
    serverFilter: {
      filterTree: null as unknown,
      fullTree: null as unknown,
      viewId: undefined as string | undefined,
      closedSliceDays: null as number | null,
      exceedsUrlLimit: false,
    },
  },
}));

vi.mock('@tanstack/react-router', () => ({
  useSearch: () => ({
    view: viewState.view,
    ...(viewState.type ? { type: viewState.type } : {}),
    ...(viewState.mode ? { mode: viewState.mode } : {}),
    ...(viewState.role ? { role: viewState.role } : {}),
    ...(viewState.q ? { q: viewState.q } : {}),
  }),
  useRouterState: (opts?: { select?: (s: { location: { pathname: string } }) => unknown }) => {
    const state = { location: { pathname: viewState.pathname } };
    return opts?.select ? opts.select(state) : state;
  },
  useNavigate: () => navigateMock,
}));
vi.mock('../components/task-list.js', () => ({
  TaskList: (props: Record<string, unknown>) => {
    listProps.current = props;
    return null;
  },
}));
vi.mock('../components/tasks-ext-table.js', () => ({
  TasksExtTable: (props: Record<string, unknown>) => {
    extTableProps.current = props;
    return null;
  },
}));
vi.mock('../components/task-kanban.js', () => ({
  TaskKanban: (props: Record<string, unknown>) => {
    kanbanProps.current = props;
    return null;
  },
}));
vi.mock('../components/task-type-picker.js', () => ({
  TaskTypePicker: () => <span data-testid="task-type-picker" />,
}));
vi.mock('../../../shared/views/list-toolbar.js', () => ({
  ListToolbar: (props: Record<string, unknown>) => {
    toolbarProps.current = props;
    return (
      <div data-testid="toolbar">
        <div data-testid="toolbar-left">{props.left as ReactNode}</div>
        <div data-testid="toolbar-right">{props.right as ReactNode}</div>
      </div>
    );
  },
}));
vi.mock('../../../shared/views/view-settings.js', () => ({ ViewSettings: () => null }));
vi.mock('../../../shared/views/kanban-view-settings.js', () => ({
  KanbanViewSettings: () => null,
}));
vi.mock('../../../shared/views/use-filter-workspace.js', () => ({
  useFilterWorkspace: (args: Record<string, unknown>) => {
    workspaceCalls.push(args);
    return toolbar;
  },
}));
vi.mock('../../../shared/views/list-ext/use-list-ext.js', () => ({
  useListExt: () => ({
    params: { filter: [], sort: [], group: extState.group, totals: extState.totals },
    sort: [],
    group: extState.group,
    totals: extState.totals,
    applyViewExt: vi.fn(),
    reset: vi.fn(),
    cycleColumnSort: vi.fn(),
  }),
}));
vi.mock('../../../shared/lib/use-debounced-value.js', () => ({
  useDebouncedValue: (value: string) => value,
}));
vi.mock('../../../shared/ui/use-element-fits.js', () => ({
  useElementFits: (_ref: unknown, fits: (width: number) => boolean) => fits(widthState.width),
}));
vi.mock('../../../shared/api/task-stages.js', () => ({
  useTaskStages: (args: Record<string, unknown>) => {
    stagesCalls.push(args);
    return { data: [] };
  },
}));
vi.mock('../../../shared/api/tasks-counters.js', () => ({
  useTaskCounters: () => ({ data: countersState.data }),
}));
vi.mock('../../../shared/api/projects-available.js', () => ({ projectsAvailable: () => true }));
vi.mock('../../../shared/views/task-card-fields.js', () => ({ useTaskCardFields: () => [] }));
vi.mock('../../../shared/views/task-filter-fields.js', () => ({
  TASK_DEFAULT_VISIBLE_FIELDS: [],
  TASK_EXCLUDE_FROM_SERVER_TREE: new Set(),
  taskBuiltinPresets: [],
  taskListPresets: [],
  taskSearchText: () => '',
  useTaskFilterDefs: () => [],
}));
vi.mock('../lib/task-fields.js', () => ({ useTaskListFields: () => [] }));
vi.mock('../../../shared/tasks/task-create-store.js', () => ({ openTaskCreate: vi.fn() }));
// #435: журнал тянет реестр атрибутов, плоский реестр колонок и виды рамки.
vi.mock('../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: [] }),
}));
vi.mock('../../../shared/views/task-table-fields.js', () => ({ useTaskTableFields: () => [] }));
vi.mock('../../../shared/views/list-ext/use-list-export-action.js', () => ({
  useListExportAction: () => exportCsvMock,
}));
vi.mock('../../../shared/views/list-ext/saved-views-api.js', () => ({
  useJournalSavedViews: () => ({ data: [] }),
  useCreateSavedView: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteSavedView: () => ({ mutate: vi.fn() }),
}));

beforeEach(() => {
  listProps.current = null;
  extTableProps.current = null;
  kanbanProps.current = null;
  toolbarProps.current = null;
  workspaceCalls.length = 0;
  stagesCalls.length = 0;
  countersState.data = undefined;
  navigateMock.mockReset();
  exportCsvMock.mockReset();
  toolbar.query = 'Смета';
  toolbar.filters = {};
  toolbar.activeBuiltinId = null;
  toolbar.activeViewId = null;
  toolbar.advancedTree = null;
  toolbar.isUserTouched = false;
  toolbar.hasComplexTree = false;
  toolbar.setQuery.mockReset();
  toolbar.setFilter.mockReset();
  toolbar.setFilters.mockReset();
  toolbar.resetAll.mockReset();
  toolbar.serverFilter = {
    filterTree: null,
    fullTree: null,
    viewId: undefined,
    closedSliceDays: null,
    exceedsUrlLimit: false,
  };
  viewState.pathname = '/tasks';
  viewState.view = 'list';
  viewState.type = undefined;
  viewState.mode = undefined;
  viewState.role = undefined;
  viewState.q = undefined;
  widthState.width = 1600;
  extState.group = undefined;
  extState.totals = [];
});

afterEach(() => {
  cleanup();
});

describe('TasksPage — серверный поиск (#956)', () => {
  it('журнал получает debounced search и пустой клиентский query', () => {
    render(<TasksPage />);

    expect(listProps.current?.search).toBe('Смета');
    expect((listProps.current?.filter as { query?: string }).query).toBe('');
  });

  it('доска «Мой план» получает тот же search', () => {
    viewState.view = 'kanban';
    render(<TasksPage />);

    expect(kanbanProps.current?.search).toBe('Смета');
  });

  it('адаптивная шапка: <1400 переносит роль и счётчики во вторую строку, <820 — ещё и селект типа (#1870, #1999)', () => {
    const roleName = `${ui.tasks.roleLabel}: ${ui.tasks.modeAllMine}`;
    countersState.data = { actionRequired: 3, overdue: 2 };

    // Широкая шапка: всё в одной строке тулбара — вторая строка не рендерится.
    widthState.width = 1600;
    render(<TasksPage />);
    expect(
      within(screen.getByTestId('toolbar-right')).getByRole('button', { name: roleName }),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('toolbar-right')).getByRole('button', {
        name: new RegExp(ui.tasks.summaryAttention),
      }),
    ).toBeTruthy();
    expect(within(screen.getByTestId('toolbar-left')).getByTestId('task-type-picker')).toBeTruthy();
    cleanup();

    // 1280 (<1400): роль и счётчики — во второй строке вне тулбара, селект типа ещё в тулбаре.
    widthState.width = 1280;
    render(<TasksPage />);
    expect(
      screen.getByTestId('toolbar-right').contains(screen.getByRole('button', { name: roleName })),
    ).toBe(false);
    expect(
      screen
        .getByTestId('toolbar-right')
        .contains(screen.getByRole('button', { name: new RegExp(ui.tasks.summaryAttention) })),
    ).toBe(false);
    expect(within(screen.getByTestId('toolbar-left')).getByTestId('task-type-picker')).toBeTruthy();
    cleanup();

    // 800 (<820): и селект типа уходит во вторую строку вне тулбара.
    widthState.width = 800;
    render(<TasksPage />);
    expect(
      screen.getByTestId('toolbar-left').contains(screen.getByTestId('task-type-picker')),
    ).toBe(false);
    expect(screen.getByTestId('task-type-picker')).toBeTruthy();
  });

  it('per-type viewKey в списке и канбане: подключает columnsBridge для канбана и card_fields (#1925)', () => {
    const overtimeId = 'fffacc48-11db-441c-b465-2d9ce37effef';
    viewState.view = 'list';
    viewState.type = overtimeId;
    render(<TasksPage />);

    expect(workspaceCalls.at(-1)?.viewKey).toBe(`tasks.list.type.${overtimeId}`);
    expect(listProps.current?.viewKey).toBe(`tasks.list.type.${overtimeId}`);
    expect(listProps.current?.typeId).toBe(overtimeId);
    expect(toolbarProps.current?.columnsMode).toBe('columns');
    expect(workspaceCalls.at(-1)?.columnsBridge).toBeTruthy();

    cleanup();
    viewState.view = 'kanban';
    viewState.type = overtimeId;
    render(<TasksPage />);

    expect(workspaceCalls.at(-1)?.viewKey).toBe(`tasks.kanban.type.${overtimeId}`);
    expect(kanbanProps.current?.viewKey).toBe(`tasks.kanban.type.${overtimeId}`);
    expect(kanbanProps.current?.typeId).toBe(overtimeId);
    expect(toolbarProps.current?.columnsMode).toBe('card_fields');
    expect(workspaceCalls.at(-1)?.columnsBridge).toBeTruthy();
  });

  it('при активных итогах без группировки рендерит TasksExtTable с per-type viewKey (#1925)', () => {
    const overtimeId = 'fffacc48-11db-441c-b465-2d9ce37effef';
    viewState.view = 'list';
    viewState.type = overtimeId;
    extState.totals = [{ fn: 'sum', field: 'cf.c882247e-0cb8-45f6-a830-32ff3891bc88' }];
    render(<TasksPage />);

    expect(listProps.current).toBeNull();
    expect(extTableProps.current?.viewKey).toBe(`tasks.list.type.${overtimeId}`);
    expect(extTableProps.current?.typeId).toBe(overtimeId);
  });

  it('при selectedTypeId не пробрасывает per-type фильтры в счётчики всех типов и применяет «Требует действия» после сброса типа (#1925)', () => {
    const overtimeId = 'fffacc48-11db-441c-b465-2d9ce37effef';
    const otherTypeId = '11111111-1111-4111-8111-111111111111';
    viewState.view = 'list';
    viewState.type = overtimeId;
    toolbar.serverFilter = {
      filterTree: {
        kind: 'group',
        logic: 'and',
        items: [
          { kind: 'rule', field: 'cf.d7dd45db-3b84-4180-95ef-30d31680e464', op: 'is_not_empty' },
        ],
      },
      fullTree: null,
      viewId: '00000000-0000-4000-8000-000000000999',
      closedSliceDays: null,
      exceedsUrlLimit: false,
    };
    const { rerender } = render(<TasksPage />);

    // В запрос счётчиков всех типов уходит базовый срез, а не per-type filterTree/viewId.
    expect(stagesCalls.at(-1)?.filterTree).toEqual(BUILTIN_TASK_RECENT_14D_TREE);
    expect(stagesCalls.at(-1)?.viewId).toBeUndefined();

    // Навигация по истории на другой `?type=...` синхронизирует selectedTypeId без размонтирования.
    viewState.type = otherTypeId;
    rerender(<TasksPage />);
    expect(workspaceCalls.at(-1)?.viewKey).toBe(`tasks.list.type.${otherTypeId}`);

    // Клик по «Требует действия» из per-type режима сбрасывает тип и применяет scope после смены viewKey.
    countersState.data = { actionRequired: 3, overdue: 2 };
    widthState.width = 1280;
    rerender(<TasksPage />);
    const attentionBtn = screen.getByRole('button', {
      name: new RegExp(ui.tasks.summaryAttention),
    });
    fireEvent.click(attentionBtn);
    expect(workspaceCalls.at(-1)?.viewKey).toBe('tasks.list');
    expect(toolbar.setFilters).toHaveBeenCalledWith({ scope: 'my_actions' });
  });

  it('синхронизирует поиск/роль в URL, передаёт search в CSV и сбрасывает фильтры по onResetFilters (#1970)', () => {
    viewState.view = 'list';
    viewState.role = 'assignee';
    render(<TasksPage />);

    // Роль из URL доходит до списка, а поиск синхронизируется через navigate({ replace: true }).
    expect(listProps.current?.role).toBe('assignee');
    expect(listProps.current?.hasActiveFilters).toBe(true);
    expect(navigateMock).toHaveBeenCalledWith(expect.objectContaining({ to: '.', replace: true }));

    // CSV-экспорт получает активный поисковый запрос.
    const onExportCsv = toolbarProps.current?.onExportCsv as (() => void) | undefined;
    expect(onExportCsv).toBeTypeOf('function');
    onExportCsv?.();
    expect(exportCsvMock).toHaveBeenCalledWith(expect.objectContaining({ search: 'Смета' }));

    // Сброс фильтров очищает поиск, фильтры и роль.
    const onResetFilters = listProps.current?.onResetFilters as (() => void) | undefined;
    onResetFilters?.();
    expect(toolbar.setQuery).toHaveBeenCalledWith('');
    expect(toolbar.resetAll).toHaveBeenCalledTimes(1);
  });

  it('не вызывает navigate и игнорирует чужой search при уходе с /tasks и на неактивной вкладке пейджера (#1466, #1970)', () => {
    // 1. Уход с `/tasks` на `/letters?role=observer&q=письмо`: чужой search не применяется, navigate не зовётся.
    viewState.pathname = '/letters';
    viewState.role = 'observer';
    viewState.q = 'письмо';
    toolbar.query = 'Смета';
    render(<TasksPage />);

    expect(listProps.current?.role).toBeUndefined();
    expect(navigateMock).not.toHaveBeenCalled();

    // 2. На `/tasks`, но вкладка мобильного пейджера неактивна (`isActiveTab={false}`): URL не трогаем.
    cleanup();
    navigateMock.mockReset();
    viewState.pathname = '/tasks';
    viewState.role = 'creator';
    render(<TasksPage isActiveTab={false} />);

    expect(listProps.current?.role).toBeUndefined();
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it('читает ?mode=all из URL, синхронизирует смену режима в обе стороны и не дёргает navigate после unmount (#1994)', () => {
    viewState.view = 'list';
    viewState.mode = undefined;
    widthState.width = 1280;
    toolbar.query = '';
    const { rerender, unmount } = render(<TasksPage />);

    // 1. Внешняя смена URL `undefined → 'all'` обновляет режим без размонтирования.
    expect(listProps.current?.mode).toBe('all_mine');
    viewState.mode = 'all';
    rerender(<TasksPage />);
    expect(listProps.current?.mode).toBe('all');

    // 2. Переход в «Все мои» (`all → all_mine`) через onShowAllMine очищает `?mode` в URL.
    const onShowAllMine = listProps.current?.onShowAllMine as (() => void) | undefined;
    expect(onShowAllMine).toBeTypeOf('function');
    navigateMock.mockReset();
    act(() => {
      onShowAllMine?.();
    });
    expect(listProps.current?.mode).toBe('all_mine');
    expect(navigateMock).toHaveBeenCalledWith(expect.objectContaining({ to: '.', replace: true }));
    const clearSearchFn = (
      navigateMock.mock.calls[0]?.[0] as {
        search: (prev: Record<string, unknown>) => Record<string, unknown>;
      }
    ).search;
    expect(clearSearchFn({ view: 'list', mode: 'all' })).toEqual({ view: 'list', mode: undefined });

    // 3. Переход в «Все доступные» (`all_mine → all`) через TaskModeSwitch записывает `?mode=all` в URL.
    navigateMock.mockReset();
    fireEvent.click(
      screen.getByRole('button', { name: `${ui.tasks.roleLabel}: ${ui.tasks.modeAllMine}` }),
    );
    fireEvent.click(screen.getByRole('option', { name: ui.tasks.scopeAll }));
    expect(listProps.current?.mode).toBe('all');
    expect(navigateMock).toHaveBeenCalledWith(expect.objectContaining({ to: '.', replace: true }));
    const setAllSearchFn = (
      navigateMock.mock.calls[0]?.[0] as {
        search: (prev: Record<string, unknown>) => Record<string, unknown>;
      }
    ).search;
    expect(setAllSearchFn({ view: 'list' })).toEqual({ view: 'list', mode: 'all' });

    // 4. После размонтирования (уход со страницы) cleanup не вызывает `navigate` на чужом маршруте.
    const staleShowAllMine = listProps.current?.onShowAllMine as (() => void) | undefined;
    navigateMock.mockReset();
    unmount();
    staleShowAllMine?.();
    expect(navigateMock).not.toHaveBeenCalled();
  });
});
