import { Injectable } from '@nestjs/common';
import {
  isServerManagedPermission,
  Permission,
  SERVER_MANAGED_PERMISSIONS,
  SystemRole,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../database/prisma.service.js';
import type { TransactionClient } from '../database/transaction-runner.js';
import { RequestSecurityContext } from '../http/request-security-context.js';
import { getOrLoadOrgRoleCache } from './org-role-cache.js';
import type {
  PermissionHolder,
  RoleMembershipOptions,
  RoleMembershipReader,
} from './role-membership.port.js';

/** Предохранитель рекурсии: глубина дерева подразделений на порядок меньше. */
const MAX_DEPTH = 32;

/**
 * Реализация RoleMembershipReader (ADR-0034 п. 4, #2018):
 * один запрос с рекурсивным CTE — подъём по управленческим предкам сотрудника и
 * объединение прямых ролей с ролями привязанных подразделений.
 *
 * Учёт «Режима администратора» (#2018):
 * - Если текущий HTTP-запрос содержит `RequestSecurityContext` для `userId` и не задан
 *   `opts.bypassSecurityContext`, то вне режима админа роль `admin` исключается
 *   (с фолбэком на системную роль `employee`, если у пользователя была `admin` и 0 прочих ролей);
 * - В кэше `org-role-cache` хранятся строго БД-роли под двумя раздельными префиксами
 *   (`base` без `admin` и `full` со всеми БД-ролями);
 * - Права серверного надзора (`SERVER_MANAGED_PERMISSIONS`) добавляются в памяти
 *   поверх копии массива ТОЛЬКО при `ctx.adminMode && ctx.supervision` и никогда не
 *   попадают в кэш `full` (защита фоновых BullMQ-воркеров от утечки секретов).
 */
@Injectable()
export class RoleMembershipProvider implements RoleMembershipReader {
  constructor(private readonly prisma: PrismaService) {}

  async effectiveRoleIds(
    userId: string,
    tx?: TransactionClient,
    opts?: RoleMembershipOptions,
  ): Promise<string[]> {
    const includeInactive = opts?.includeInactive === true;
    const { excludeAdmin } = this.resolveMode(userId, opts);
    const load = async (): Promise<string[]> => {
      if (!excludeAdmin) {
        const rows = await this.db(tx).$queryRaw<{ role_id: string }[]>(
          this.roleIdsQuery(userId, includeInactive),
        );
        return rows.map((row) => row.role_id);
      }
      const roles = await this.loadRolesExcludingAdmin(userId, includeInactive, tx);
      return roles.map((row) => row.id);
    };
    if (tx || includeInactive || opts?.fresh) return load();
    const scope = excludeAdmin ? 'base' : 'full';
    return getOrLoadOrgRoleCache(this.prisma, `role:ids:${scope}:${userId}`, load, (ids) => [
      ...ids,
    ]);
  }

  async effectiveRoles(
    userId: string,
    tx?: TransactionClient,
    opts?: RoleMembershipOptions,
  ): Promise<{ id: string; code: string }[]> {
    const includeInactive = opts?.includeInactive === true;
    const { excludeAdmin } = this.resolveMode(userId, opts);
    const load = async (): Promise<{ id: string; code: string }[]> => {
      if (excludeAdmin) {
        return this.loadRolesExcludingAdmin(userId, includeInactive, tx);
      }
      return this.db(tx).$queryRaw<{ id: string; code: string }[]>(
        Prisma.sql`
          WITH ${this.roleIdsCte(userId, includeInactive)}
          SELECT r.id AS id, r.code AS code
          FROM role_ids ri JOIN roles r ON r.id = ri.role_id
          ORDER BY r.code
        `,
      );
    };
    if (tx || includeInactive || opts?.fresh) return load();
    const scope = excludeAdmin ? 'base' : 'full';
    return getOrLoadOrgRoleCache(this.prisma, `role:roles:${scope}:${userId}`, load, (rows) =>
      rows.map((r) => ({ ...r })),
    );
  }

  async effectivePermissions(
    userId: string,
    tx?: TransactionClient,
    opts?: RoleMembershipOptions,
  ): Promise<Permission[]> {
    const { excludeAdmin, addSupervision } = this.resolveMode(userId, opts);
    const load = async (): Promise<Permission[]> => {
      if (excludeAdmin) {
        return this.loadPermissionsExcludingAdmin(userId, tx);
      }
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
      return this.filterKnownPermissions(rows);
    };
    const base =
      tx || opts?.fresh
        ? await load()
        : await getOrLoadOrgRoleCache(
            this.prisma,
            `role:perms:${excludeAdmin ? 'base' : 'full'}:${userId}`,
            load,
            (perms) => [...perms],
          );
    if (!addSupervision) return base;
    return [...new Set<Permission>([...base, ...SERVER_MANAGED_PERMISSIONS])].sort();
  }

  /**
   * Держатели права (#55): те же правила, что у `effectivePermissions`, но
   * от права к сотрудникам — один запрос на весь список адресатов.
   * Для `SERVER_MANAGED_PERMISSIONS` после миграции #2018 возвращает `[]` (fail-closed).
   */
  async holdersOf(
    permission: Permission,
    tx?: TransactionClient,
    opts?: { fresh?: boolean },
  ): Promise<PermissionHolder[]> {
    // Серверные права надзора управляются только через .env в активном режиме админа (#2018).
    if (isServerManagedPermission(permission)) return [];
    const adminRoleFilter =
      permission === Permission.CORE_ADMIN
        ? Prisma.sql`AND r.code = 'admin'`
        : Prisma.sql`AND r.code <> 'admin'`;
    const load = async (): Promise<PermissionHolder[]> =>
      this.db(tx).$queryRaw<PermissionHolder[]>(
        Prisma.sql`
          WITH RECURSIVE perm_roles AS (
            SELECT rp.role_id
            FROM role_permissions rp
            JOIN roles r ON r.id = rp.role_id
            WHERE rp.permission = ${permission}
              ${adminRoleFilter}
          ), subtree(id, role_id, depth, visited) AS (
            SELECT d.id, dr.role_id, 0, ARRAY[d.id] FROM department_roles dr
            JOIN departments d ON d.id = dr.department_id AND d.is_active AND d.kind = 'management'
            JOIN roles r ON r.id = dr.role_id AND r.code <> 'admin'
            JOIN perm_roles pr ON pr.role_id = dr.role_id
            UNION ALL
            SELECT child.id, s.role_id, s.depth + 1, s.visited || child.id FROM departments child
            JOIN subtree s ON child.parent_id = s.id
            WHERE s.depth < ${MAX_DEPTH} AND child.is_active AND child.kind = 'management' AND NOT (child.id = ANY(s.visited))
          ), dept_with_non_admin_role(id, depth, visited) AS (
            SELECT d.id, 0, ARRAY[d.id] FROM department_roles dr
            JOIN departments d ON d.id = dr.department_id AND d.is_active AND d.kind = 'management'
            JOIN roles r ON r.id = dr.role_id AND r.code <> 'admin'
            UNION ALL
            SELECT child.id, s.depth + 1, s.visited || child.id FROM departments child
            JOIN dept_with_non_admin_role s ON child.parent_id = s.id
            WHERE s.depth < ${MAX_DEPTH} AND child.is_active AND child.kind = 'management' AND NOT (child.id = ANY(s.visited))
          )
          SELECT DISTINCT u.id AS id, u.display_name AS "displayName"
          FROM users u
          WHERE u.status = 'active'
            AND (
              EXISTS (SELECT 1 FROM user_roles ur JOIN perm_roles pr ON pr.role_id = ur.role_id WHERE ur.user_id = u.id)
              OR EXISTS (SELECT 1 FROM subtree s JOIN perm_roles pr ON pr.role_id = s.role_id WHERE s.id = u.department_id)
              OR (
                EXISTS (SELECT 1 FROM role_permissions ep JOIN roles er ON er.id = ep.role_id WHERE er.code = 'employee' AND ep.permission = ${permission})
                AND EXISTS (SELECT 1 FROM user_roles ur JOIN roles ar ON ar.id = ur.role_id WHERE ur.user_id = u.id AND ar.code = 'admin')
                AND NOT EXISTS (SELECT 1 FROM user_roles ur2 JOIN roles r2 ON r2.id = ur2.role_id WHERE ur2.user_id = u.id AND r2.code <> 'admin')
                AND NOT EXISTS (SELECT 1 FROM dept_with_non_admin_role drs WHERE drs.id = u.department_id)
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

  /**
   * Определяет, нужно ли исключать роль `admin` и подмешивать `.env`-надзор для `userId` (#2018).
   * Строгий fail-closed: вне HTTP-запроса (BullMQ, outbox, `@Public()`-колбэки) или при
   * несовпадении `ctx.userId` спящая роль `admin` НЕ активируется (регистронезависимо).
   */
  private resolveMode(
    userId: string,
    opts?: RoleMembershipOptions,
  ): { excludeAdmin: boolean; addSupervision: boolean } {
    if (typeof opts?.excludeAdmin === 'boolean')
      return { excludeAdmin: opts.excludeAdmin, addSupervision: false };
    if (opts?.bypassSecurityContext) return { excludeAdmin: false, addSupervision: false };
    const ctx = RequestSecurityContext.current();
    if (!ctx || !ctx.userId || ctx.userId.toLowerCase() !== userId.toLowerCase()) {
      return { excludeAdmin: true, addSupervision: false };
    }
    if (!ctx.adminMode) return { excludeAdmin: true, addSupervision: false };
    return { excludeAdmin: false, addSupervision: ctx.supervision };
  }

  /** Загружает роли без `admin`; если у пользователя была роль `admin` и 0 других ролей — фолбэк на `employee` (#2018). */
  private async loadRolesExcludingAdmin(
    userId: string,
    includeInactive: boolean,
    tx?: TransactionClient,
  ): Promise<{ id: string; code: string }[]> {
    const all = await this.db(tx).$queryRaw<{ id: string; code: string }[]>(Prisma.sql`
      WITH ${this.roleIdsCte(userId, includeInactive)}
      SELECT r.id AS id, r.code AS code FROM role_ids ri JOIN roles r ON r.id = ri.role_id ORDER BY r.code
    `);
    const hadAdmin = all.some((role) => role.code === SystemRole.ADMIN);
    const nonAdmin = all.filter((role) => role.code !== SystemRole.ADMIN);
    if (nonAdmin.length > 0 || !hadAdmin) return nonAdmin;
    const employeeRole = await this.db(tx).role.findUnique({
      where: { code: 'employee' },
      select: { id: true, code: true },
    });
    return employeeRole ? [employeeRole] : [];
  }

  /** Загружает права без `admin` с тем же точным фолбэком на права роли `employee` (#2018). */
  private async loadPermissionsExcludingAdmin(
    userId: string,
    tx?: TransactionClient,
  ): Promise<Permission[]> {
    const roles = await this.loadRolesExcludingAdmin(userId, false, tx);
    if (roles.length === 0) return [];
    const roleIds = roles.map((role) => role.id);
    const rows = await this.db(tx).$queryRaw<{ permission: string }[]>(
      Prisma.sql`
        SELECT DISTINCT rp.permission AS permission
        FROM role_permissions rp
        JOIN roles ro ON ro.id = rp.role_id
        WHERE rp.role_id = ANY(${roleIds}::uuid[])
          AND NOT (rp.permission = 'core.admin' AND ro.code <> 'admin')
        ORDER BY permission
      `,
    );
    return this.filterKnownPermissions(rows);
  }

  private filterKnownPermissions(rows: readonly { permission: string }[]): Permission[] {
    const known = new Set<string>(Object.values(Permission));
    return rows
      .map((row) => row.permission)
      .filter((permission): permission is Permission => known.has(permission));
  }

  private roleIdsQuery(userId: string, includeInactive = false): Prisma.Sql {
    return Prisma.sql`
      WITH ${this.roleIdsCte(userId, includeInactive)}
      SELECT role_id FROM role_ids
    `;
  }

  private roleIdsCte(userId: string, includeInactive = false): Prisma.Sql {
    const activeOnly = includeInactive ? Prisma.empty : Prisma.sql`AND u.status = 'active'`;
    return Prisma.sql`
      RECURSIVE chain(id, parent_id, depth, visited) AS (
        SELECT d.id, d.parent_id, 0, ARRAY[d.id] FROM departments d JOIN users u ON u.department_id = d.id
        WHERE u.id = ${userId}::uuid ${activeOnly} AND d.is_active AND d.kind = 'management'
        UNION ALL
        SELECT p.id, p.parent_id, c.depth + 1, c.visited || p.id FROM departments p JOIN chain c ON c.parent_id = p.id
        WHERE c.depth < ${MAX_DEPTH} AND p.is_active AND p.kind = 'management' AND NOT (p.id = ANY(c.visited))
      ), role_ids AS (
        SELECT ur.role_id FROM user_roles ur JOIN users u ON u.id = ur.user_id
        WHERE ur.user_id = ${userId}::uuid ${activeOnly}
        UNION
        SELECT dr.role_id FROM department_roles dr JOIN chain c ON c.id = dr.department_id
        JOIN departments d ON d.id = dr.department_id AND d.is_active AND d.kind = 'management'
        JOIN roles r ON r.id = dr.role_id AND r.code <> 'admin'
      )
    `;
  }

  private db(tx?: TransactionClient) {
    return tx ?? this.prisma;
  }
}
