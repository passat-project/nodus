// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { EmployeeProjectsTab, EmployeeTasksTab } from './employee-journal-tabs.js';

/**
 * #956: журналы карточки сотрудника пагинированы — поиск строки инструментов
 * обязан уходить на сервер (`search` в хуке), а не фильтровать загруженную
 * страницу на клиенте. Компоненты покрываются с заглушками тяжёлых
 * презентационных слоёв (таблица/тулбар имеют свои тесты shared/views).
 */

const { assigneeTasks, memberProjects, debounced, state } = vi.hoisted(() => ({
  assigneeTasks: vi.fn(),
  memberProjects: vi.fn(),
  debounced: vi.fn((value: string) => value),
  state: {
    isMobile: false,
    tasksRefetch: vi.fn(),
    projectsRefetch: vi.fn(),
    tasksError: false,
    projectsError: false,
  },
}));

vi.mock('../../../shared/api/user-relations.js', () => ({
  useAssigneeTasks: assigneeTasks,
  useMemberProjects: memberProjects,
}));
vi.mock('../../../shared/lib/use-mobile.js', () => ({
  useIsMobile: () => state.isMobile,
}));
vi.mock('../../../shared/api/projects-available.js', () => ({ projectsAvailable: () => true }));
vi.mock('../../../app/shell/use-card-stack.js', () => ({ useOpenCard: () => vi.fn() }));
vi.mock('../../../shared/lib/use-debounced-value.js', () => ({
  useDebouncedValue: (value: string) => debounced(value),
}));
vi.mock('../../../shared/ui/entity-card/card-tab-toolbar.js', () => ({
  CardTabToolbar: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../../shared/views/data-table.js', () => ({
  DataTable: ({ isError, onRetry }: { isError?: boolean; onRetry?: () => void }) =>
    isError ? (
      <button type="button" onClick={onRetry}>
        table-retry
      </button>
    ) : null,
}));
vi.mock('../../../shared/views/list-toolbar.js', () => ({ ListToolbar: () => null }));
vi.mock('../../../shared/views/view-settings.js', () => ({ ViewSettings: () => null }));
vi.mock('../../../shared/views/task-table-fields.js', () => ({ useTaskTableFields: () => [] }));
vi.mock('../../../shared/views/project-table-fields.js', () => ({
  useProjectTableFields: () => [],
}));
vi.mock('../../../shared/views/task-filter-fields.js', () => ({
  TASK_DEFAULT_VISIBLE_FIELDS: [],
  TASK_EXCLUDE_FROM_SERVER_TREE: new Set(),
  taskBuiltinPresets: [],
  taskSearchText: () => '',
  useTaskFilterDefs: () => [],
}));
vi.mock('../../../shared/views/use-filter-workspace.js', () => ({
  useFilterWorkspace: () => ({
    query: 'Смета',
    filters: {},
    views: [],
    setFilter: vi.fn(),
    serverFilter: {
      filterTree: null,
      fullTree: null,
      closedSliceDays: null,
      exceedsUrlLimit: false,
    },
  }),
}));
vi.mock('../../../shared/views/project-filter-fields.js', () => ({
  PROJECT_DEFAULT_VISIBLE_FIELDS: [],
  PROJECT_EXCLUDE_FROM_SERVER_TREE: new Set(),
  projectBuiltinPresets: [],
  projectSearchText: () => '',
  useProjectFilterDefs: () => [],
}));
vi.mock('../../../shared/views/use-list-toolbar.js', () => ({
  useFilteredList: (rows: unknown[]) => rows,
}));

beforeEach(() => {
  state.isMobile = false;
  state.tasksError = false;
  state.projectsError = false;
  state.tasksRefetch = vi.fn();
  state.projectsRefetch = vi.fn();
  assigneeTasks.mockImplementation(() => ({
    data: { items: [] },
    isLoading: false,
    isError: state.tasksError,
    refetch: state.tasksRefetch,
  }));
  memberProjects.mockImplementation(() => ({
    data: { items: [] },
    isLoading: false,
    isError: state.projectsError,
    refetch: state.projectsRefetch,
  }));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('EmployeeTasksTab — серверный поиск (#956)', () => {
  it('debounced строка уходит в useAssigneeTasks, клиентский query пуст', () => {
    render(<EmployeeTasksTab userId="user-1" onCreateTask={vi.fn()} />);

    expect(debounced).toHaveBeenCalledWith('Смета');
    expect(assigneeTasks).toHaveBeenCalledWith(
      'user-1',
      'Смета',
      expect.objectContaining({ filter: [] }),
    );
  });

  it('пробрасывает isError и onRetry в DataTable и MobileTaskListView (W9-18)', () => {
    state.tasksError = true;
    const { rerender } = render(<EmployeeTasksTab userId="user-1" onCreateTask={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'table-retry' }));
    expect(state.tasksRefetch).toHaveBeenCalledTimes(1);

    state.isMobile = true;
    rerender(<EmployeeTasksTab userId="user-1" onCreateTask={vi.fn()} />);
    expect(screen.getByText(ui.common.loadError)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.common.retry }));
    expect(state.tasksRefetch).toHaveBeenCalledTimes(2);
  });
});

describe('EmployeeProjectsTab — серверный поиск (#956)', () => {
  it('debounced строка уходит в useMemberProjects вместе с доступностью домена и extParams', () => {
    render(<EmployeeProjectsTab userId="user-1" />);

    expect(memberProjects).toHaveBeenCalledWith('user-1', {
      enabled: true,
      search: 'Смета',
      ext: expect.objectContaining({ filter: [] }),
    });
  });

  it('пробрасывает isError и onRetry в DataTable и MobileEmployeeProjectsList (W9-18)', () => {
    state.projectsError = true;
    const { rerender } = render(<EmployeeProjectsTab userId="user-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'table-retry' }));
    expect(state.projectsRefetch).toHaveBeenCalledTimes(1);

    state.isMobile = true;
    rerender(<EmployeeProjectsTab userId="user-1" />);
    expect(screen.getByText(ui.common.loadError)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.common.retry }));
    expect(state.projectsRefetch).toHaveBeenCalledTimes(2);
  });
});
