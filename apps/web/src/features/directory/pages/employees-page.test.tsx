// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ui } from '@nodus/contracts';

import { EmployeesPage } from './employees-page.js';

/**
 * Счётчик шапки «Сотрудники» (#723): число — штат (действующие), а не длина
 * выдачи справочника. Уволенный остаётся строкой журнала, но в счёт не входит —
 * так же считает карточка «Сотрудники» на Главной.
 */

const demo = vi.hoisted(() => {
  const item = (id: string, status: 'active' | 'deactivated') => ({
    id,
    displayName: id,
    status,
    avatarUrl: null,
    positionName: null,
    departmentName: null,
    email: `${id}@test.local`,
    managerId: null,
    departmentId: null,
    positionId: null,
  });
  return {
    items: [
      item('a-active', 'active'),
      item('b-active', 'active'),
      item('c-dismissed', 'deactivated'),
    ],
  };
});

vi.mock('@tanstack/react-router', () => ({
  useSearch: () => ({}),
  useNavigate: () => vi.fn(),
  useRouterState: ({ select }: { select: (state: unknown) => unknown }) =>
    select({ location: { pathname: '/directory' } }),
}));
vi.mock('../api/directory-api.js', () => ({
  useUsersList: () => ({ data: { items: demo.items }, isLoading: false }),
  useFilteredUsersList: () => ({ data: { items: demo.items }, isLoading: false }),
  useDepartmentTree: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }),
}));
vi.mock('../api/department-actions-api.js', () => ({
  useReorderDepartments: () => ({ mutate: vi.fn() }),
}));
vi.mock('../../../shared/views/employee-filter-fields.js', () => ({
  EMPLOYEE_DEFAULT_VISIBLE_FIELDS: ['department', 'position', 'manager', 'status'],
  useEmployeeFilterDefs: () => [],
  employeeSearchText: () => '',
}));
vi.mock('../../../shared/views/use-filter-workspace.js', () => ({
  useFilterWorkspace: () => ({
    query: '',
    setQuery: vi.fn(),
    filters: {},
    setFilter: vi.fn(),
    setFilters: vi.fn(),
    resetAll: vi.fn(),
    presets: [],
    pinnedId: undefined,
    savePreset: vi.fn(),
    deletePreset: vi.fn(),
    togglePin: vi.fn(),
    viewKey: 'directory.employees',
    entity: 'employee',
    views: [],
    effectivePin: null,
    activeViewId: null,
    activeBuiltinId: null,
    advancedTree: null,
    hasComplexTree: false,
    serverFilter: {
      filterTree: null,
      fullTree: null,
      viewId: undefined,
      closedSliceDays: null,
      exceedsUrlLimit: false,
    },
    visibleFieldIds: [],
    addVisibleField: vi.fn(),
    hideVisibleField: vi.fn(),
    setVisibleFields: vi.fn(),
    applySavedView: vi.fn(),
    applyBuiltin: vi.fn(),
    applyAdvancedTree: vi.fn(),
    togglePinRef: vi.fn(),
    saveFilter: vi.fn(),
    updateFilter: vi.fn(),
    deleteFilter: vi.fn(),
    applyDefaultsForAll: vi.fn(),
    canManageCompanyDefaults: false,
    advancedEnabled: true,
    isLoadingWorkspace: false,
  }),
}));
vi.mock('../../../shared/views/list-toolbar.js', () => ({ ListToolbar: () => null }));
vi.mock('../lib/use-header-geometry.js', () => ({
  useHeaderGeometry: () => ({ rootRef: { current: null }, topShift: 0, rowWidth: 1200 }),
}));
vi.mock('../../../app/shell/use-card-stack.js', () => ({ useOpenCard: () => vi.fn() }));
// Страница по умолчанию открывает «Список»: таблица не участвует в проверке
// счётчика, а её движок требует ResizeObserver в jsdom.
vi.mock('../../../shared/views/data-table.js', () => ({ DataTable: () => null }));
vi.mock('../../../shared/auth-store.js', () => ({
  useAuthStore: (selector: (state: { user: null }) => unknown) => selector({ user: null }),
}));
// Тяжёлые оверлеи страницы не участвуют в проверке счётчика.
vi.mock('../components/department-dialog.js', () => ({ DepartmentDialog: () => null }));
vi.mock('../components/department-panel.js', () => ({ DepartmentPanel: () => null }));
vi.mock('../components/invite-dialog.js', () => ({ InviteDialog: () => null }));
vi.mock('../components/employee-settings-dialog.js', () => ({
  EmployeeSettingsDialog: () => null,
}));

afterEach(() => {
  cleanup();
});

describe('EmployeesPage: счётчик шапки (#723)', () => {
  it('в заголовке штат — действующие, а не длина выдачи справочника', () => {
    const active = demo.items.filter((user) => user.status === 'active').length;
    expect(active).toBeLessThan(demo.items.length);

    render(<EmployeesPage />);

    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading.textContent).toBe(`${ui.employees.title}${active}`);
    expect(heading.textContent).not.toBe(`${ui.employees.title}${demo.items.length}`);
  });
});
