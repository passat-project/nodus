// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
    isMobile: false,
    usersError: false,
    filteredError: false,
    filterTree: null as unknown,
    refetchUsers: vi.fn(),
    refetchFiltered: vi.fn(),
    lastTableProps: null as Record<string, unknown> | null,
    lastMobileProps: null as Record<string, unknown> | null,
  };
});

vi.mock('@tanstack/react-router', () => ({
  useSearch: () => ({}),
  useNavigate: () => vi.fn(),
  useRouterState: ({ select }: { select: (state: unknown) => unknown }) =>
    select({ location: { pathname: '/directory' } }),
}));
vi.mock('../../../shared/lib/use-mobile.js', () => ({
  useIsMobile: () => demo.isMobile,
}));
vi.mock('../api/directory-api.js', () => ({
  useUsersList: () => ({
    data: { items: demo.items },
    isLoading: false,
    isError: demo.usersError,
    refetch: demo.refetchUsers,
  }),
  useFilteredUsersList: () => ({
    data: { items: demo.items },
    isLoading: false,
    isError: demo.filteredError,
    refetch: demo.refetchFiltered,
  }),
  useDepartmentTree: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }),
}));
vi.mock('../api/department-actions-api.js', () => ({
  useReorderDepartments: () => ({ mutate: vi.fn() }),
}));
vi.mock('../../../shared/views/employee-filter-fields.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../shared/views/employee-filter-fields.js')>();
  return {
    ...actual,
    EMPLOYEE_BUILTIN_PRESETS: [],
    EMPLOYEE_DEFAULT_VISIBLE_FIELDS: ['department', 'position', 'manager', 'status'],
    useEmployeeFilterDefs: () => [],
    employeeSearchText: () => '',
  };
});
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
      filterTree: demo.filterTree,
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
vi.mock('../../../shared/views/data-table.js', () => ({
  DataTable: (props: Record<string, unknown>) => {
    demo.lastTableProps = props;
    return props.isError ? (
      <button type="button" onClick={props.onRetry as () => void}>
        table-retry
      </button>
    ) : null;
  },
}));
vi.mock('../components/mobile-employee-card-list.js', () => ({
  MobileEmployeeCardList: (props: Record<string, unknown>) => {
    demo.lastMobileProps = props;
    return props.isError ? (
      <button type="button" onClick={props.onRetry as () => void}>
        mobile-retry
      </button>
    ) : null;
  },
}));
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

beforeEach(() => {
  demo.isMobile = false;
  demo.usersError = false;
  demo.filteredError = false;
  demo.filterTree = null;
  demo.refetchUsers = vi.fn();
  demo.refetchFiltered = vi.fn();
  demo.lastTableProps = null;
  demo.lastMobileProps = null;
});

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
    // При снятом фильтре («Статус = Все», `filterTree === null`) таблица честно показывает всех (#1873).
    const rows = demo.lastTableProps?.rows as Array<{ status: string }>;
    expect(rows).toHaveLength(demo.items.length);
  });

  it('пробрасывает isError и onRetry активного запроса в DataTable и MobileEmployeeCardList (W9-18)', () => {
    demo.usersError = true;
    const { rerender } = render(<EmployeesPage />);
    fireEvent.click(screen.getByRole('button', { name: 'table-retry' }));
    expect(demo.refetchUsers).toHaveBeenCalledTimes(1);

    demo.isMobile = true;
    demo.usersError = false;
    demo.filterTree = { kind: 'group', op: 'and', items: [] };
    demo.filteredError = true;
    rerender(<EmployeesPage />);
    fireEvent.click(screen.getByRole('button', { name: 'mobile-retry' }));
    expect(demo.refetchFiltered).toHaveBeenCalledTimes(1);
  });
});
