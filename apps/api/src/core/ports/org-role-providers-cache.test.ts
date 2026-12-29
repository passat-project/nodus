import { describe, expect, it, vi } from 'vitest';
import { Permission } from '@nodus/contracts';

import { OrgStructureProvider } from './org-structure.provider.js';
import { RoleMembershipProvider } from './role-membership.provider.js';

describe('Кэширование OrgStructureProvider и RoleMembershipProvider (#1431)', () => {
  it('RoleMembershipProvider кэширует effectiveRoleIds/effectiveRoles/effectivePermissions/holdersOf и обходит кэш при tx', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ role_id: 'r1' }])
      .mockResolvedValueOnce([{ id: 'r1', code: 'admin' }])
      .mockResolvedValueOnce([
        { permission: Permission.TASK_CREATE },
        { permission: 'unknown.perm' },
      ])
      .mockResolvedValueOnce([{ id: 'u1', displayName: 'Иван' }]);
    const txQueryRaw = vi.fn().mockResolvedValue([{ role_id: 'r-tx' }]);

    const prisma = { $queryRaw: queryRaw };
    const tx = { $queryRaw: txQueryRaw };
    const provider = new RoleMembershipProvider(prisma as never);

    const bypass = { bypassSecurityContext: true };
    expect(await provider.effectiveRoleIds('u1', undefined, bypass)).toEqual(['r1']);
    expect(await provider.effectiveRoleIds('u1', undefined, bypass)).toEqual(['r1']);

    expect(await provider.effectiveRoles('u1', undefined, bypass)).toEqual([
      { id: 'r1', code: 'admin' },
    ]);
    expect(await provider.effectiveRoles('u1', undefined, bypass)).toEqual([
      { id: 'r1', code: 'admin' },
    ]);

    expect(await provider.effectivePermissions('u1', undefined, bypass)).toEqual([
      Permission.TASK_CREATE,
    ]);
    expect(await provider.effectivePermissions('u1', undefined, bypass)).toEqual([
      Permission.TASK_CREATE,
    ]);

    expect(await provider.holdersOf(Permission.TASK_CREATE)).toEqual([
      { id: 'u1', displayName: 'Иван' },
    ]);
    expect(await provider.holdersOf(Permission.TASK_CREATE)).toEqual([
      { id: 'u1', displayName: 'Иван' },
    ]);

    // По одному SQL-запросу на каждый метод, повторные попали в кэш.
    expect(queryRaw).toHaveBeenCalledTimes(4);

    // При переданном tx кэш обходится.
    expect(await provider.effectiveRoleIds('u1', tx as never, bypass)).toEqual(['r-tx']);
    expect(txQueryRaw).toHaveBeenCalledTimes(1);
  });

  it('OrgStructureProvider кэширует subordinateIds/departmentOf/departmentAncestorIds/managerChainOf и обходит кэш при tx', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ id: 'u2' }, { id: 'u1' }])
      .mockResolvedValueOnce([{ id: 'd1' }, { id: 'd0' }])
      .mockResolvedValueOnce([{ id: 'm1' }]);
    const findUnique = vi.fn().mockResolvedValue({
      department: { id: 'd1', kind: 'management', isActive: true },
    });
    const txFindUnique = vi.fn().mockResolvedValue({
      department: { id: 'd-legal', kind: 'legal', isActive: true },
    });

    const prisma = { $queryRaw: queryRaw, user: { findUnique } };
    const tx = { $queryRaw: vi.fn().mockResolvedValue([]), user: { findUnique: txFindUnique } };
    const provider = new OrgStructureProvider(prisma as never);

    expect(await provider.subordinateIds('u1')).toEqual(['u2']);
    expect(await provider.subordinateIds('u1')).toEqual(['u2']);

    expect(await provider.departmentOf('u1')).toBe('d1');
    expect(await provider.departmentOf('u1')).toBe('d1');

    expect(await provider.departmentAncestorIds('u1')).toEqual(['d1', 'd0']);
    expect(await provider.departmentAncestorIds('u1')).toEqual(['d1', 'd0']);

    expect(await provider.managerChainOf('u1')).toEqual(['m1']);
    expect(await provider.managerChainOf('u1')).toEqual(['m1']);

    expect(queryRaw).toHaveBeenCalledTimes(3);
    expect(findUnique).toHaveBeenCalledTimes(1);

    // Транзакционное чтение обходит кэш.
    expect(await provider.departmentOf('u1', tx as never)).toBeNull();
    expect(await provider.departmentAncestorIds('u1', tx as never)).toEqual([]);
    expect(await provider.managerChainOf('u1', tx as never)).toEqual([]);
    expect(txFindUnique).toHaveBeenCalledTimes(1);
  });
});
