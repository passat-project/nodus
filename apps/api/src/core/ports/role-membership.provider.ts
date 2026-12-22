import { Injectable } from '@nestjs/common';
import { Permission } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../database/prisma.service.js';
import type { TransactionClient } from '../database/transaction-runner.js';
import { getOrLoadOrgRoleCache } from './org-role-cache.js';
import type { RoleMembershipReader, PermissionHolder } from './role-membership.port.js';

/** Предохранитель рекурсии: глубина дерева подразделений на порядок меньше. */
const MAX_DEPTH = 32;

/**
 * Реализация RoleMembershipReader (ADR-0034, п. 4): один запрос с рекурсивным
 * CTE — подъём по управленческим предкам сотрудника и объединение прямых
 * ролей с ролями привязанных подразделений. N+1 нет: роль, привязанная к
 * корню, действует на всех, а перевод сотрудника между подразделениями
 * меняет набор прав без пересборки связей.
 */
@Injectable()
export class RoleMembershipProvider implements RoleMembershipReader {
  constructor(private readonly prisma: PrismaService) {}

  async effectiveRoleIds(
    userId: string,
    tx?: TransactionClient,
    opts?: { includeInactive?: boolean },
  ): Promise<string[]> {
    const includeInactive = opts?.includeInactive === true;
    const load = async (): Promise<string[]> => {
      const rows = await this.db(tx).$queryRaw<{ role_id: string }[]>(
        this.roleIdsQuery(userId, includeInactive),
      );
      return rows.map((row) => row.role_id);
    };
    if (tx || includeInactive) return load();
    return getOrLoadOrgRoleCache(this.prisma, `role:ids:${userId}`, load, (ids) => [...ids]);
  }

  async effectiveRoles(
    userId: string,
    tx?: TransactionClient,
    opts?: { fresh?: boolean },
  ): Promise<{ id: string; code: string }[]> {
    const load = async (): Promise<{ id: string; code: string }[]> =>
      this.db(tx).$queryRaw<{ id: string; code: string }[]>(
        Prisma.sql`
          WITH ${this.roleIdsCte(userId)}
          SELECT r.id AS id, r.code AS code
          FROM role_ids ri JOIN roles r ON r.id = ri.role_id
          ORDER BY r.code
        `,
      );
    if (tx || opts?.fresh) return load();
    return getOrLoadOrgRoleCache(this.prisma, `role:roles:${userId}`, load, (rows) =>
      rows.map((r) => ({ ...r })),
    );
  }

  async effectivePermissions(
    userId: string,
    tx?: TransactionClient,
    opts?: { fresh?: boolean },
  ): Promise<Permission[]> {
    const load = async (): Promise<Permission[]> => {
      const rows = await this.db(tx).$queryRaw<{ permission: string }[]>(
        Prisma.sql`
          WITH ${this.roleIdsCte(userId)}
          SELECT DISTINCT rp.permission AS permission
          FROM role_permissions rp
          JOIN role_ids ri ON ri.role_id = rp.role_id
          JOIN roles ro ON ro.id = rp.role_id
          WHERE NOT (rp.permission = 'core.admin' AND ro.code <> 'admin')
          ORDER BY permission
        `,
      );
      const known = new Set<string>(Object.values(Permission));
      return rows
        .map((row) => row.permission)
        .filter((permission): permission is Permission => known.has(permission));
    };
    if (tx || opts?.fresh) return load();
    return getOrLoadOrgRoleCache(this.prisma, `role:perms:${userId}`, load, (perms) => [...perms]);
  }

  /**
   * Держатели права (#55): те же правила, что у `effectivePermissions`, но
   * от права к сотрудникам — один запрос на весь список адресатов. Поддерево
   * подразделений раскрывается от привязанных ролей вниз (роль подразделения
   * действует на него и всех вложенных); архивные привязки и уволенные не
   * участвуют.
   */
  async holdersOf(
    permission: Permission,
    tx?: TransactionClient,
    opts?: { fresh?: boolean },
  ): Promise<PermissionHolder[]> {
    const load = async (): Promise<PermissionHolder[]> =>
      this.db(tx).$queryRaw<PermissionHolder[]>(
        Prisma.sql`
          WITH RECURSIVE perm_roles AS (
            SELECT rp.role_id
            FROM role_permissions rp
            JOIN roles r ON r.id = rp.role_id
            WHERE rp.permission = ${permission}
              AND NOT (rp.permission = 'core.admin' AND r.code <> 'admin')
          ), subtree(id, role_id, depth, visited) AS (
            SELECT d.id, dr.role_id, 0, ARRAY[d.id]
            FROM department_roles dr
            JOIN departments d ON d.id = dr.department_id AND d.is_active AND d.kind = 'management'
            JOIN roles r ON r.id = dr.role_id AND r.code <> 'admin'
            JOIN perm_roles pr ON pr.role_id = dr.role_id
            UNION ALL
            SELECT child.id, s.role_id, s.depth + 1, s.visited || child.id
            FROM departments child JOIN subtree s ON child.parent_id = s.id
            WHERE s.depth < ${MAX_DEPTH}
              AND child.is_active
              AND child.kind = 'management'
              AND NOT (child.id = ANY(s.visited))
          )
          SELECT DISTINCT u.id AS id, u.display_name AS "displayName"
          FROM users u
          WHERE u.status = 'active'
            AND (
              EXISTS (
                SELECT 1 FROM user_roles ur JOIN perm_roles pr ON pr.role_id = ur.role_id
                WHERE ur.user_id = u.id
              )
              OR EXISTS (
                SELECT 1 FROM subtree s JOIN perm_roles pr ON pr.role_id = s.role_id
                WHERE s.id = u.department_id
              )
            )
          ORDER BY u.display_name, u.id
        `,
      );
    if (tx || opts?.fresh) return load();
    return getOrLoadOrgRoleCache(this.prisma, `role:holders:${permission}`, load, (rows) =>
      rows.map((r) => ({ ...r })),
    );
  }

  /** Ссылки на роли по списку ID (#1208): валидация и отображение правил доступа БЗ. */
  async roleRefs(
    ids: readonly string[],
    tx?: TransactionClient,
  ): Promise<{ id: string; code: string; name: string }[]> {
    if (ids.length === 0) return [];
    return this.db(tx).role.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, code: true, name: true },
    });
  }

  /** Активные сотрудники — носители любой из указанных ролей (прямо или через управленческие подразделения, #1466). */
  async memberIdsOfRoles(roleIds: readonly string[], tx?: TransactionClient): Promise<string[]> {
    const unique = [...new Set(roleIds)];
    if (unique.length === 0) return [];
    const rows = await this.db(tx).$queryRaw<{ id: string }[]>(Prisma.sql`
      WITH RECURSIVE subtree(id, depth, visited) AS (
        SELECT d.id, 0, ARRAY[d.id]
        FROM department_roles dr
        JOIN departments d ON d.id = dr.department_id AND d.is_active AND d.kind = 'management'
        JOIN roles r ON r.id = dr.role_id AND r.code <> 'admin'
        WHERE dr.role_id = ANY(${unique}::uuid[])
        UNION ALL
        SELECT child.id, s.depth + 1, s.visited || child.id
        FROM departments child JOIN subtree s ON child.parent_id = s.id
        WHERE s.depth < ${MAX_DEPTH}
          AND child.is_active
          AND child.kind = 'management'
          AND NOT (child.id = ANY(s.visited))
      )
      SELECT DISTINCT u.id::text AS id
      FROM users u
      WHERE u.status = 'active'
        AND (
          EXISTS (
            SELECT 1 FROM user_roles ur
            WHERE ur.user_id = u.id AND ur.role_id = ANY(${unique}::uuid[])
          )
          OR EXISTS (
            SELECT 1 FROM subtree s WHERE s.id = u.department_id
          )
        )
    `);
    return rows.map((r) => r.id);
  }

  private roleIdsQuery(userId: string, includeInactive = false): Prisma.Sql {
    return Prisma.sql`
      WITH ${this.roleIdsCte(userId, includeInactive)}
      SELECT role_id FROM role_ids
    `;
  }

  /** `chain` — активное управленческое подразделение сотрудника и все его активные
   *  управленческие предки (с защитой `visited` от циклов, W17-29);
   *  `role_ids` — прямые роли ∪ роли активных управленческих привязок.
   *  По умолчанию учитывает только `u.status = 'active'`; `includeInactive = true`
   *  используется bind-проверкой для `invited`/перевода до активации (#1639). */
  private roleIdsCte(userId: string, includeInactive = false): Prisma.Sql {
    const activeOnly = includeInactive ? Prisma.empty : Prisma.sql`AND u.status = 'active'`;
    return Prisma.sql`
      RECURSIVE chain(id, parent_id, depth, visited) AS (
        SELECT d.id, d.parent_id, 0, ARRAY[d.id]
        FROM departments d JOIN users u ON u.department_id = d.id
        WHERE u.id = ${userId}::uuid ${activeOnly}
          AND d.is_active
          AND d.kind = 'management'
        UNION ALL
        SELECT p.id, p.parent_id, c.depth + 1, c.visited || p.id
        FROM departments p JOIN chain c ON p.id = c.parent_id
        WHERE c.depth < ${MAX_DEPTH}
          AND p.is_active
          AND p.kind = 'management'
          AND NOT (p.id = ANY(c.visited))
      ), role_ids AS (
        SELECT ur.role_id
        FROM user_roles ur
        JOIN users u ON u.id = ur.user_id
        WHERE ur.user_id = ${userId}::uuid ${activeOnly}
        UNION
        SELECT dr.role_id
        FROM department_roles dr
        JOIN chain c ON c.id = dr.department_id
        JOIN departments d ON d.id = dr.department_id AND d.is_active AND d.kind = 'management'
        JOIN roles r ON r.id = dr.role_id AND r.code <> 'admin'
      )
    `;
  }

  private db(tx?: TransactionClient) {
    return tx ?? this.prisma;
  }
}
