// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Permission, ui, type Role } from '@nodus/contracts';
import { TooltipProvider } from '@nodus/ui/components/tooltip';

import { useAuthStore } from '../auth-store.js';
import { RoleColumnHeader } from './role-column-header.js';

const mocks = vi.hoisted(() => ({
  createMutate: vi.fn(),
  toggleMutate: vi.fn(),
  pending: new Set<string>(),
}));

vi.mock('../api/role-admin.js', () => ({
  useCreateRole: () => ({ mutate: mocks.createMutate, isPending: false }),
}));

vi.mock('../api/roles.js', () => ({
  rolePermissionKey: (roleId: string, permission: string) => `${roleId}:${permission}`,
  useToggleRolePermission: () => ({ mutate: mocks.toggleMutate, isPending: false }),
  usePendingRolePermissions: () => mocks.pending,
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
  permissions: [
    Permission.CORE_ADMIN,
    Permission.DIRECTORY_READ,
    Permission.ABSENCE_APPROVE,
    Permission.TASK_CREATE,
  ],
  memberCount: 1,
  departmentCount: 0,
  preview: [],
};

function renderHeader(role: Role, modulePermissions: Permission[]) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RoleColumnHeader
          role={role}
          canManage
          temporary={false}
          modulePermissions={modulePermissions}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe('RoleColumnHeader: копирование и массовые действия (#1639)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pending = new Set<string>();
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

  it('копирование исключает core.admin и права, которые актор не вправе выдавать, и обрезает имя до ≤128', async () => {
    const longRole: Role = { ...ADMIN_ROLE, name: 'Р'.repeat(126) };
    renderHeader(longRole, [Permission.DIRECTORY_READ]);

    const trigger = screen.getByRole('button', { name: `${ui.access.roleMenu}: ${longRole.name}` });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByText(ui.access.copyRole));

    expect(mocks.createMutate).toHaveBeenCalledTimes(1);
    const payload = mocks.createMutate.mock.calls[0]![0] as {
      name: string;
      permissions: Permission[];
    };
    expect(payload.name.length).toBeLessThanOrEqual(128);
    expect(payload.permissions).not.toContain(Permission.CORE_ADMIN);
    expect(payload.permissions).not.toContain(Permission.TASK_CREATE);
    // DIRECTORY_READ есть у актора, ABSENCE_APPROVE делегируется через CORE_ADMIN.
    expect(payload.permissions).toEqual([Permission.DIRECTORY_READ, Permission.ABSENCE_APPROVE]);
  });

  it('«Открыть всё» включает делегируемые права core.admin и отключается при pending для роли', async () => {
    const customRole: Role = {
      ...ADMIN_ROLE,
      id: 'role-custom',
      code: 'custom',
      name: 'Отдел',
      isSystem: false,
      permissions: [],
    };
    renderHeader(customRole, [
      Permission.DIRECTORY_READ,
      Permission.ABSENCE_APPROVE,
      Permission.TASK_CREATE,
    ]);

    const trigger = screen.getByRole('button', { name: `${ui.access.roleMenu}: Отдел` });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByText(ui.access.openAll));

    expect(mocks.toggleMutate).toHaveBeenCalledTimes(2);
    expect(mocks.toggleMutate).toHaveBeenCalledWith({
      roleId: 'role-custom',
      permission: Permission.DIRECTORY_READ,
      granted: true,
    });
    expect(mocks.toggleMutate).toHaveBeenCalledWith({
      roleId: 'role-custom',
      permission: Permission.ABSENCE_APPROVE,
      granted: true,
    });

    // При pending-мутации для роли пункты «Открыть всё / Закрыть всё» отключены.
    cleanup();
    mocks.toggleMutate.mockClear();
    mocks.pending = new Set(['role-custom:directory.read']);
    renderHeader(customRole, [Permission.DIRECTORY_READ, Permission.ABSENCE_APPROVE]);

    const trigger2 = screen.getByRole('button', { name: `${ui.access.roleMenu}: Отдел` });
    fireEvent.pointerDown(trigger2, { button: 0, ctrlKey: false });
    fireEvent.click(trigger2);
    const openAllItem = (await screen.findByText(ui.access.openAll)).closest('[role="menuitem"]');
    const closeAllItem = screen.getByText(ui.access.closeAll).closest('[role="menuitem"]');
    expect(openAllItem?.getAttribute('aria-disabled')).toBe('true');
    expect(closeAllItem?.getAttribute('aria-disabled')).toBe('true');
  });
});
