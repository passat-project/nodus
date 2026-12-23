// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Permission, type Role, type RoleMembers } from '@nodus/contracts';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const apiMock = vi.hoisted(() => vi.fn());
vi.mock('../api-client.js', () => ({ api: apiMock, ApiError: Error }));

import { rolesKeys } from './roles.js';
import {
  roleMemberKey,
  roleMembersKey,
  usePendingRoleMembers,
  useToggleRoleMember,
  useUpdateRole,
} from './role-admin.js';

const ROLE: Role = {
  id: 'role-1',
  code: 'custom',
  name: 'Отдел',
  description: 'Описание',
  isSystem: false,
  permissions: [Permission.DIRECTORY_READ],
  memberCount: 1,
  departmentCount: 0,
  preview: [],
};

function makeWrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

afterEach(() => {
  apiMock.mockReset();
});

describe('role-admin: точечный откат и очередь участников', () => {
  it('useUpdateRole.onError откатывает только поля body, не затирая параллельное изменение permissions', async () => {
    const { client, wrapper } = makeWrapper();
    client.setQueryData<Role[]>(rolesKeys.list(), [ROLE]);

    let rejectPatch!: (err: Error) => void;
    apiMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectPatch = reject;
        }),
    );

    const { result } = renderHook(() => useUpdateRole(), { wrapper });
    act(() => {
      result.current.mutate({ id: ROLE.id, body: { name: 'Новое имя' } });
    });

    await waitFor(() =>
      expect(client.getQueryData<Role[]>(rolesKeys.list())?.[0]?.name).toBe('Новое имя'),
    );

    // Пока PATCH имени в полёте, соседняя мутация изменила permissions роли.
    client.setQueryData<Role[]>(rolesKeys.list(), (roles) =>
      roles?.map((r) =>
        r.id === ROLE.id
          ? { ...r, permissions: [Permission.DIRECTORY_READ, Permission.TASK_CREATE] }
          : r,
      ),
    );

    rejectPatch(new Error('500'));
    await waitFor(() => expect(result.current.isError).toBe(true));

    const updated = client.getQueryData<Role[]>(rolesKeys.list())?.[0];
    // Откатилось только имя; параллельно выданное право сохранилось.
    expect(updated?.name).toBe('Отдел');
    expect(updated?.permissions).toEqual([Permission.DIRECTORY_READ, Permission.TASK_CREATE]);
  });

  it('useToggleRoleMember отменяет roleMembersKey, выставляет usePendingRoleMembers и инвалидирует rolesKeys.all', async () => {
    const { client, wrapper } = makeWrapper();
    client.setQueryData<Role[]>(rolesKeys.list(), [ROLE]);
    client.setQueryData<RoleMembers>(roleMembersKey(ROLE.id), { users: [], departments: [] });
    const cancelSpy = vi.spyOn(client, 'cancelQueries');
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries');

    let resolvePut!: (value: Role) => void;
    apiMock.mockImplementationOnce(
      () =>
        new Promise<Role>((resolve) => {
          resolvePut = resolve;
        }),
    );

    const { result } = renderHook(
      () => ({
        toggle: useToggleRoleMember(),
        pending: usePendingRoleMembers(ROLE.id),
      }),
      { wrapper },
    );

    act(() => {
      result.current.toggle.mutate({
        roleId: ROLE.id,
        target: { kind: 'user', ref: { id: 'u-1', displayName: 'Иванов', avatarUrl: null } },
        add: true,
      });
    });

    await waitFor(() =>
      expect(result.current.pending.has(roleMemberKey('user', 'u-1'))).toBe(true),
    );
    expect(cancelSpy).toHaveBeenCalledWith({ queryKey: roleMembersKey(ROLE.id) });

    resolvePut({ ...ROLE, memberCount: 2 });
    await waitFor(() => expect(result.current.pending.size).toBe(0));
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: rolesKeys.all });
  });
});
