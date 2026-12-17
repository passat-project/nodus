// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Permission, ui, type Role } from '@nodus/contracts';
import { TooltipProvider } from '@nodus/ui/components/tooltip';

import { useAuthStore } from '../auth-store.js';
import { RoleColumnHeader } from './role-column-header.js';

const createMutate = vi.fn();

vi.mock('../api/role-admin.js', () => ({
  useCreateRole: () => ({ mutate: createMutate, isPending: false }),
}));

vi.mock('../api/roles.js', () => ({
  useToggleRolePermission: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock('./role-members-popover.js', () => ({
  RoleMembersPopover: () => null,
}));

/** Фикстура системной роли «Администратор» с правом `core.admin`. */
const ADMIN_ROLE: Role = {
  id: 'role-admin',
  code: 'admin',
  name: 'Администратор',
  description: null,
  isSystem: true,
  permissions: [Permission.CORE_ADMIN, Permission.DIRECTORY_READ, Permission.TASK_CREATE],
  memberCount: 1,
  departmentCount: 0,
  preview: [],
};

describe('RoleColumnHeader: копирование «Администратора» (#1639)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({
      status: 'authenticated',
      user: {
        id: 'admin-1',
        email: 'admin@nodus.by',
        displayName: 'Администратор',
        permissions: [Permission.CORE_ADMIN, Permission.ROLE_MANAGE, Permission.DIRECTORY_READ],
      },
    });
  });

  afterEach(() => {
    cleanup();
    useAuthStore.setState({ status: 'unknown', user: null });
  });

  it('отфильтровывает Permission.CORE_ADMIN при создании копии роли «Администратор»', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <RoleColumnHeader
            role={ADMIN_ROLE}
            canManage
            temporary={false}
            modulePermissions={[Permission.DIRECTORY_READ]}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    const trigger = screen.getByRole('button', { name: `${ui.access.roleMenu}: Администратор` });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByText(ui.access.copyRole));

    expect(createMutate).toHaveBeenCalledTimes(1);
    const payload = createMutate.mock.calls[0]![0] as { permissions: Permission[] };
    expect(payload.permissions).not.toContain(Permission.CORE_ADMIN);
    expect(payload.permissions).toEqual([Permission.DIRECTORY_READ, Permission.TASK_CREATE]);
  });
});
