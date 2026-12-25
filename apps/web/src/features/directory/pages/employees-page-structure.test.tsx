// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { DepartmentNode, UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { EmployeesPage } from './employees-page.js';
import {
  makeStructureNode,
  makeStructurePerson,
  STRUCTURE_TEST_USERS,
} from './employees-page-structure.fixtures.js';

/**
 * Страница сотрудников (#768): вход в «Структуру» центрирует моё
 * подразделение и открывает постоянную панель, поиск выбирает
 * подразделение/сотрудника, шестерёнка открывает настройки поверх панели,
 * старые URL нормализуются. Компоненты канваса/панелей подменены — проверяется
 * композиция страницы.
 */

const openSettings = (props: Record<string, unknown>) => props.onOpenSettings as () => void;

const state = vi.hoisted(() => ({
  view: undefined as string | undefined,
  navigate: vi.fn(),
  users: [] as UserListItem[],
  usersError: false,
  refetchUsers: vi.fn(),
  tree: { data: [] as unknown[], isLoading: false, isError: false, refetch: vi.fn() },
  dept: null as Record<string, unknown> | null,
  divisions: null as Record<string, unknown> | null,
  dialogs: null as Record<string, unknown> | null,
}));

vi.mock('@tanstack/react-router', () => ({
  useSearch: () => ({ view: state.view }),
  useNavigate: () => state.navigate,
  useRouterState: ({ select }: { select: (value: unknown) => unknown }) =>
    select({ location: { pathname: '/company' } }),
}));
vi.mock('../api/directory-api.js', () => ({
  useUsersList: () => ({
    data: { items: state.users },
    isLoading: false,
    isError: state.usersError,
    refetch: state.refetchUsers,
  }),
  useFilteredUsersList: () => ({ data: { items: state.users }, isLoading: false }),
  useDepartmentTree: () => state.tree,
}));
vi.mock('../api/department-actions-api.js', () => ({
  useReorderDepartments: () => ({ mutate: vi.fn() }),
}));
vi.mock('../lib/use-header-geometry.js', () => ({
  useHeaderGeometry: () => ({ rootRef: { current: null }, topShift: 0, rowWidth: 1200 }),
}));
vi.mock('../lib/use-can-manage-directory.js', () => ({ useCanManageDirectory: () => true }));
vi.mock('../../../app/shell/use-card-stack.js', () => ({ useOpenCard: () => vi.fn() }));
vi.mock('../../../shared/auth-store.js', () => ({
  useAuthStore: (selector: (value: { user: { id: string } }) => unknown) =>
    selector({ user: { id: 'me' } }),
}));
vi.mock('../../../shared/views/use-list-toolbar.js', () => ({
  useListToolbar: () => ({ filters: [], query: '' }),
  useFilteredList: (items: unknown[]) => items,
}));
vi.mock('../../../shared/views/use-filter-workspace.js', () => ({
  useFilterWorkspace: () => ({
    filters: {},
    query: '',
    serverFilter: {
      filterTree: null,
      fullTree: null,
      closedSliceDays: null,
      exceedsUrlLimit: false,
    },
  }),
}));
vi.mock('../../../shared/views/employee-filter-fields.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../shared/views/employee-filter-fields.js')>()),
  useEmployeeFilterDefs: () => [],
}));
vi.mock('../../../shared/views/data-table.js', () => ({
  DataTable: () => <div data-testid="data-table" />,
}));
vi.mock('../../../shared/views/list-toolbar.js', () => ({
  ListToolbar: (p: { left?: ReactNode }) => <div data-testid="list-toolbar">{p.left}</div>,
}));
vi.mock('../components/divisions-view.js', () => ({
  DivisionsView: (props: Record<string, unknown>) => {
    state.divisions = props;
    return (
      <div data-testid="divisions-view" data-selected={(props.selectedId as string) ?? ''}>
        <button onClick={() => (props.onSelect as (id: string) => void)('main')}>
          select-main
        </button>
      </div>
    );
  },
}));
vi.mock('../components/structure-header.js', () => ({
  StructureHeader: (props: Record<string, unknown>) => (
    <div data-testid="structure-header">
      <button onClick={() => (props.onInvite as () => void)()}>invite</button>
      <button onClick={() => (props.onPickDepartment as (id: string) => void)('bim')}>
        pick-dept
      </button>
      <button
        onClick={() =>
          (props.onPickEmployee as (u: UserListItem) => void)(STRUCTURE_TEST_USERS[0]!)
        }
      >
        pick-me
      </button>
    </div>
  ),
}));
vi.mock('../components/department-panel.js', () => ({
  DepartmentPanel: (props: Record<string, unknown>) => {
    state.dept = props;
    return (
      <div data-testid="dept-panel">
        {(props.node as DepartmentNode | null)?.name ?? ''}
        <button aria-label="settings-panel" onClick={openSettings(props)} />
      </div>
    );
  },
}));
vi.mock('../components/department-action-dialogs.js', () => ({
  DepartmentActionDialogs: (props: Record<string, unknown>) => {
    state.dialogs = props;
    return <div data-testid="action-dialogs" />;
  },
}));
vi.mock('../components/employee-settings-dialog.js', () => ({
  EmployeeSettingsDialog: () => <div data-testid="employee-settings" />,
}));
vi.mock('../components/department-dialog.js', () => ({
  DepartmentDialog: (props: { open: boolean }) =>
    props.open ? <div data-testid="department-dialog" /> : null,
}));
vi.mock('../components/invite-dialog.js', () => ({
  InviteDialog: (props: { open: boolean }) =>
    props.open ? <div data-testid="invite-dialog" /> : null,
}));

beforeEach(() => {
  state.view = undefined;
  state.navigate = vi.fn();
  state.users = STRUCTURE_TEST_USERS;
  state.usersError = false;
  state.refetchUsers = vi.fn();
  state.tree = {
    data: [makeStructureNode('main', 'Компания', [makeStructureNode('bim', 'BIM-отдел')])],
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  };
  state.dept = null;
  state.divisions = null;
  state.dialogs = null;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('EmployeesPage: вкладки и структура (#768)', () => {
  it('вход в структуру центрирует моё подразделение и открывает панель', async () => {
    state.view = 'structure';
    render(<EmployeesPage />);

    await waitFor(() => expect(screen.getByTestId('dept-panel').textContent).toBe('BIM-отдел'));
    expect(state.dept?.mainCard).toBe(false);
  });

  it('карта статистики карточек считается на странице и передаётся в дерево', async () => {
    state.view = 'structure';
    render(<EmployeesPage />);

    await waitFor(() => expect(screen.getByTestId('divisions-view')).toBeTruthy());
    const stats = state.divisions?.statsById as Map<string, { subordinates: UserListItem[] }>;
    expect(stats.has('main')).toBe(true);
    expect(stats.get('bim')?.subordinates.map((user) => user.id)).toEqual(['me']);
  });

  it('без членства панель показывает главную карточку компании', async () => {
    state.view = 'structure';
    state.users = [makeStructurePerson('me', 'Маторин Артём')];
    render(<EmployeesPage />);

    await waitFor(() => expect(screen.getByTestId('dept-panel').textContent).toBe('Компания'));
    expect(state.dept?.mainCard).toBe(true);
  });

  it('поиск: выбор подразделения и сотрудника переключает панель и подсветку', async () => {
    state.view = 'structure';
    render(<EmployeesPage />);
    await waitFor(() => expect(screen.getByTestId('dept-panel').textContent).toBe('BIM-отдел'));

    fireEvent.click(screen.getByText('pick-dept'));
    expect(screen.getByTestId('dept-panel').textContent).toBe('BIM-отдел');

    fireEvent.click(screen.getByText('pick-me'));
    await waitFor(() => expect(state.dept?.highlightUserId).toBe('me'));
  });

  it('«Найти меня»: моё подразделение, панель и подсветка моей строки', async () => {
    state.view = 'structure';
    render(<EmployeesPage />);
    await waitFor(() => expect(state.divisions).toBeTruthy());
    expect(state.divisions?.myDepartmentId).toBe('bim');

    (state.divisions?.onLocateMe as () => void)();
    await waitFor(() => expect(state.dept?.highlightUserId).toBe('me'));
    expect(state.divisions?.selectedId).toBe('bim');
  });

  it('без подразделения бейдж «Ваше подразделение» — на главной карточке компании (видят все)', async () => {
    state.view = 'structure';
    state.users = [makeStructurePerson('me', 'Маторин Артём')];
    render(<EmployeesPage />);

    await waitFor(() => expect(state.divisions).toBeTruthy());
    // myDepartmentId = своё активное подразделение, иначе главная карточка.
    expect(state.divisions?.myDepartmentId).toBe('main');
  });

  it('действия отдела — только из шапки панели: правка открывает диалог (#1118)', async () => {
    state.view = 'structure';
    render(<EmployeesPage />);
    await waitFor(() => expect(state.divisions).toBeTruthy());
    // Карточка структуры действий не несёт — обработчиков меню у неё нет.
    expect(state.divisions?.onEdit).toBeUndefined();
    (state.dept?.onEdit as (node: unknown) => void)({ id: 'bim', name: 'BIM-отдел' });
    await waitFor(() => expect(screen.getByTestId('department-dialog')).toBeTruthy());
  });

  it('успех перевода выбирает целевой узел, успех удаления — родителя (#881)', async () => {
    state.view = 'structure';
    render(<EmployeesPage />);
    await waitFor(() => expect(state.dialogs).toBeTruthy());

    (state.dialogs?.onMoved as (department: DepartmentNode, userId: string) => void)(
      makeStructureNode('bim', 'BIM-отдел'),
      'me',
    );
    await waitFor(() => expect(screen.getByTestId('dept-panel').textContent).toBe('BIM-отдел'));
    expect(state.dept?.highlightUserId).toBe('me');

    (state.dialogs?.onDeleted as (parentId: string) => void)('main');
    await waitFor(() => expect(screen.getByTestId('dept-panel').textContent).toBe('Компания'));
    expect(state.dept?.highlightUserId).toBeNull();
  });

  it('клик по карточке не закрывает постоянную панель', async () => {
    state.view = 'structure';
    render(<EmployeesPage />);
    await waitFor(() => expect(screen.getByTestId('dept-panel')).toBeTruthy());

    fireEvent.click(screen.getByText('select-main'));
    expect(screen.getByTestId('dept-panel').textContent).toBe('Компания');
    fireEvent.click(screen.getByText('select-main'));
    expect(screen.getByTestId('dept-panel').textContent).toBe('Компания');
  });

  it('шестерёнка открывает «Настройки сотрудников» поверх панели, панель остаётся', async () => {
    state.view = 'structure';
    render(<EmployeesPage />);
    await waitFor(() => expect(screen.getByTestId('dept-panel')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'settings-panel' }));
    expect(screen.getByTestId('employee-settings')).toBeTruthy();
    // Окно не подменяет панель отдела — она остаётся за ним.
    expect(screen.getByTestId('dept-panel')).toBeTruthy();
  });

  it('переход на «Список» закрывает окно настроек', async () => {
    state.view = 'structure';
    const { rerender } = render(<EmployeesPage />);
    fireEvent.click(screen.getByRole('button', { name: 'settings-panel' }));
    expect(screen.getByTestId('employee-settings')).toBeTruthy();
    state.view = undefined;
    rerender(<EmployeesPage />);
    await waitFor(() => expect(screen.queryByTestId('employee-settings')).toBeNull());
  });

  it('недоступный view (absences) и неизвестный view сбрасываются заменой с сохранением cards', async () => {
    state.view = 'absences';
    const { rerender } = render(<EmployeesPage />);
    await waitFor(() => expect(state.navigate).toHaveBeenCalledTimes(1));
    type NavCall = {
      to: string;
      replace: boolean;
      search: (prev: Record<string, unknown>) => Record<string, unknown>;
    };
    const first = state.navigate.mock.calls[0]![0] as NavCall;
    expect(first.to).toBe('/company');
    expect(first.replace).toBe(true);
    expect(
      first.search({ view: 'absences', scale: 'month', date: '2026-12-01', cards: 'employee:1' }),
    ).toEqual({ cards: 'employee:1' });

    state.view = 'what';
    rerender(<EmployeesPage />);
    await waitFor(() => expect(state.navigate).toHaveBeenCalledTimes(2));
    const second = state.navigate.mock.calls[1]![0] as NavCall;
    expect(second.search({ view: 'what', cards: 'x' })).toEqual({ cards: 'x' });
  });

  it('пустая структура — подсказка создания подразделения, панели нет', () => {
    state.view = 'structure';
    state.tree.data = [];
    render(<EmployeesPage />);
    expect(screen.getByText(ui.employees.noDepartments)).toBeTruthy();
    expect(screen.queryByTestId('dept-panel')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: ui.employees.createDepartment }));
    expect(screen.getByTestId('department-dialog')).toBeTruthy();
  });

  it('ошибка загрузки дерева или справочника людей — сообщение и адресный «Повторить» (W9-18)', () => {
    state.view = 'structure';
    state.tree.data = undefined as never;
    state.tree.isError = true;
    const { rerender } = render(<EmployeesPage />);
    expect(screen.getByText(ui.employees.departmentsLoadError)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.employees.loadErrorRetry }));
    expect(state.tree.refetch).toHaveBeenCalledTimes(1);

    state.tree.isError = false;
    state.tree.data = [makeStructureNode('main', 'Компания')];
    state.usersError = true;
    rerender(<EmployeesPage />);
    expect(screen.getByText(ui.employees.departmentsLoadError)).toBeTruthy();
    expect(screen.queryByTestId('dept-panel')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: ui.employees.loadErrorRetry }));
    expect(state.refetchUsers).toHaveBeenCalledTimes(1);
    expect(state.tree.refetch).toHaveBeenCalledTimes(1);
  });
});
