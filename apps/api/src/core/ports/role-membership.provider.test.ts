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
  });
});
