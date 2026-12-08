// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectType, ProjectTypeRole } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

import { ProjectTypeRoleDeleteDialog } from './project-type-role-delete-dialog.js';
import { ProjectTypeRoleDialog } from './project-type-role-dialog.js';
import { ProjectTypeRolesTab } from './project-type-roles-tab.js';

const mockRoles: ProjectTypeRole[] = [];
const createMutate = vi.fn();
const updateMutate = vi.fn();
const deleteMutate = vi.fn();
let usageState: {
  data:
    | { projectTypes: { id: string; name: string }[]; projects: { id: string; name: string }[] }
    | undefined;
  isLoading: boolean;
  isPending: boolean;
  isFetching: boolean;
  isError: boolean;
} = {
  data: { projectTypes: [], projects: [] },
  isLoading: false,
  isPending: false,
  isFetching: false,
  isError: false,
};

vi.mock('../../api/project-type-roles.js', () => ({
  useProjectTypeRoles: () => ({ data: mockRoles, isLoading: false }),
  useProjectTypeRoleUsage: () => usageState,
  useCreateProjectTypeRole: () => ({ mutate: createMutate, isPending: false }),
  useUpdateProjectTypeRole: () => ({ mutate: updateMutate, isPending: false }),
  useDeleteProjectTypeRole: () => ({ mutate: deleteMutate, isPending: false }),
}));

vi.mock('../../../../shared/api/departments-list.js', () => ({
  useDepartmentsList: () => [{ id: 'dept-1', name: 'Отдел АР', parentId: null }],
}));

afterEach(() => {
  cleanup();
  mockRoles.length = 0;
  createMutate.mockReset();
  updateMutate.mockReset();
  deleteMutate.mockReset();
  usageState = {
    data: { projectTypes: [], projects: [] },
    isLoading: false,
    isPending: false,
    isFetching: false,
    isError: false,
  };
});

function renderWithQuery(node: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}

const dummyType = { id: 'pt-1', name: 'Договор' } as ProjectType;

describe('ProjectTypeRolesTab и диалоги ролей (#38 п.13)', () => {
  it('показывает встроенные роли, пустое состояние без дубля подсказки и открывает диалог создания', () => {
    renderWithQuery(<ProjectTypeRolesTab type={dummyType} canSetup />);

    expect(screen.getByText(ui.projectScheme.roles.builtinManager)).toBeTruthy();
    expect(screen.getAllByText(ui.projectScheme.roles.emptyHint)).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: ui.projectScheme.roles.addRole }));
    expect(screen.getByText(ui.projectScheme.roles.newRole)).toBeTruthy();
  });

  it('создаёт роль с источником «Без значения» и защищает от двойного сабмита', async () => {
    const onClose = vi.fn();
    renderWithQuery(<ProjectTypeRoleDialog typeId="pt-1" role={null} onClose={onClose} />);

    const input = screen.getByPlaceholderText(ui.projectScheme.roles.roleNamePlaceholder);
    fireEvent.change(input, { target: { value: 'Главный архитектор' } });

    const submit = screen.getByRole('button', { name: ui.common.create });
    fireEvent.click(submit);
    fireEvent.click(submit);

    await waitFor(() => expect(createMutate).toHaveBeenCalledTimes(1));
    expect(createMutate.mock.calls[0]?.[0]).toEqual({
      name: 'Главный архитектор',
      source: { kind: 'none' },
      showInForm: true,
    });
  });

  it('блокирует удаление роли при ошибке загрузки /usage и разрешает при успехе', () => {
    const role: ProjectTypeRole = {
      id: 'r-1',
      fieldId: 'f-1',
      name: 'ГИП',
      source: { kind: 'none' },
      showInForm: true,
    };
    usageState = {
      data: undefined,
      isLoading: false,
      isPending: false,
      isFetching: false,
      isError: true,
    };
    const { rerender } = renderWithQuery(
      <ProjectTypeRoleDeleteDialog typeId="pt-1" role={role} onClose={vi.fn()} />,
    );

    expect(screen.getByText(ui.projectScheme.scheme.usageLoadError)).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: ui.projectScheme.roles.deleteRole })
        .disabled,
    ).toBe(true);

    // Во время фонового refetch на повторном открытии кнопка тоже заблокирована (fail-closed).
    usageState = {
      data: { projectTypes: [], projects: [] },
      isLoading: false,
      isPending: false,
      isFetching: true,
      isError: false,
    };
    const qcFetch = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    rerender(
      <QueryClientProvider client={qcFetch}>
        <ProjectTypeRoleDeleteDialog typeId="pt-1" role={role} onClose={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: ui.projectScheme.roles.deleteRole })
        .disabled,
    ).toBe(true);

    usageState = {
      data: { projectTypes: [{ id: 'pt-1', name: 'Договор' }], projects: [] },
      isLoading: false,
      isPending: false,
      isFetching: false,
      isError: false,
    };
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    rerender(
      <QueryClientProvider client={qc}>
        <ProjectTypeRoleDeleteDialog typeId="pt-1" role={role} onClose={vi.fn()} />
      </QueryClientProvider>,
    );
    const delBtn = screen.getByRole<HTMLButtonElement>('button', {
      name: ui.projectScheme.roles.deleteRole,
    });
    expect(delBtn.disabled).toBe(false);
    fireEvent.click(delBtn);
    expect(deleteMutate).toHaveBeenCalledWith('r-1', expect.any(Object));
  });
});
