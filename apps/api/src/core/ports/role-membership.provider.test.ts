import { describe, expect, it, vi } from 'vitest';
import { Permission } from '@nodus/contracts';

import { RoleMembershipProvider } from './role-membership.provider.js';

/**
 * Тесты SQL-запросов `RoleMembershipProvider` (#1639):
 * - по умолчанию `effectiveRoleIds` фильтрует `u.status = 'active'`;
 * - с `opts.includeInactive = true` включает роли `invited`/неактивных для bind-проверки;
 * - ветка `department_roles` исключает `r.code <> 'admin'`, а `effectivePermissions`/`holdersOf`
 *   отфильтровывают `core.admin` у любых пользовательских ролей с `code <> 'admin'`.
 */
describe('RoleMembershipProvider SQL-инварианты (#1639)', () => {
  /** Склеивает фрагменты Prisma.Sql в читаемую строку для проверки предикатов. */
  function sqlText(callArg: unknown): string {
    const query = callArg as { strings?: readonly string[]; sql?: string };
    return query.sql ?? (query.strings ?? []).join('?');
  }

  it('effectiveRoleIds фильтрует active по умолчанию и снимает фильтр при includeInactive: true', async () => {
    const queryRaw = vi.fn().mockResolvedValue([{ role_id: 'role-1' }]);
    const tx = { $queryRaw: queryRaw };
    const provider = new RoleMembershipProvider({ $queryRaw: queryRaw } as never);

    await provider.effectiveRoleIds('00000000-0000-4000-8000-000000000001', tx as never);
    const defaultSql = sqlText(queryRaw.mock.calls[0]![0]);
    expect(defaultSql).toContain("u.status = 'active'");
    expect(defaultSql).toContain("r.code <> 'admin'");

    await provider.effectiveRoleIds('00000000-0000-4000-8000-000000000001', tx as never, {
      includeInactive: true,
    });
    const inactiveSql = sqlText(queryRaw.mock.calls[1]![0]);
    expect(inactiveSql).not.toContain("u.status = 'active'");
    expect(inactiveSql).toContain("r.code <> 'admin'");
  });

  it('effectivePermissions и holdersOf исключают core.admin у ролей с code <> admin', async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);
    const tx = { $queryRaw: queryRaw };
    const provider = new RoleMembershipProvider({ $queryRaw: queryRaw } as never);

    await provider.effectivePermissions('00000000-0000-4000-8000-000000000001', tx as never);
    const permsSql = sqlText(queryRaw.mock.calls[0]![0]);
    expect(permsSql).toContain("NOT (rp.permission = 'core.admin' AND ro.code <> 'admin')");

    await provider.holdersOf(Permission.CORE_ADMIN, tx as never);
    const holdersSql = sqlText(queryRaw.mock.calls[1]![0]);
    expect(holdersSql).toContain("NOT (rp.permission = 'core.admin' AND r.code <> 'admin')");
    expect(holdersSql).toContain("r.code <> 'admin'");
    expect(holdersSql).toContain('child.is_active');
    expect(holdersSql).toContain("child.kind = 'management'");
    expect(holdersSql).toContain('ANY(s.visited)');
  });

  it('roleIdsCte и memberIdsOfRoles отсекают архивные/legal узлы на всех шагах рекурсии и защищены visited (W17-29)', async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);
    const tx = { $queryRaw: queryRaw };
    const provider = new RoleMembershipProvider({ $queryRaw: queryRaw } as never);

    await provider.effectiveRoles('00000000-0000-4000-8000-000000000001', tx as never);
    const rolesSql = sqlText(queryRaw.mock.calls[0]![0]);
    expect(rolesSql).toContain('d.is_active');
    expect(rolesSql).toContain("d.kind = 'management'");
    expect(rolesSql).toContain('p.is_active');
    expect(rolesSql).toContain("p.kind = 'management'");
    expect(rolesSql).toContain('ANY(c.visited)');

    await provider.memberIdsOfRoles(['00000000-0000-4000-8000-000000000010'], tx as never);
    const membersSql = sqlText(queryRaw.mock.calls[1]![0]);
    expect(membersSql).toContain('child.is_active');
    expect(membersSql).toContain("child.kind = 'management'");
    expect(membersSql).toContain('ANY(s.visited)');
  });

  it('effectiveRoles с opts.fresh = true обходит кэш (W17-28)', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ id: 'r1', code: 'admin' }])
      .mockResolvedValueOnce([{ id: 'r2', code: 'employee' }]);
    const prisma = { $queryRaw: queryRaw };
    const provider = new RoleMembershipProvider(prisma as never);

    const cached1 = await provider.effectiveRoles('00000000-0000-4000-8000-000000000099');
    const cached2 = await provider.effectiveRoles('00000000-0000-4000-8000-000000000099');
    expect(cached1).toEqual([{ id: 'r1', code: 'admin' }]);
    expect(cached2).toEqual([{ id: 'r1', code: 'admin' }]);
    expect(queryRaw).toHaveBeenCalledTimes(1);

    const fresh = await provider.effectiveRoles('00000000-0000-4000-8000-000000000099', undefined, {
      fresh: true,
    });
    expect(fresh).toEqual([{ id: 'r2', code: 'employee' }]);
    expect(queryRaw).toHaveBeenCalledTimes(2);
  });
});
