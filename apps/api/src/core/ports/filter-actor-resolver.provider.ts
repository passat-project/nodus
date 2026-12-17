import { Injectable } from '@nestjs/common';
import { actorTokenKey, Permission, type ActorToken, type AuthUser } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../database/prisma.service.js';
import { DomainException } from '../errors/domain-exception.js';
import {
  EMPTY_RESOLVED_ACTORS,
  type FilterActorResolver,
  type ResolvedActorResult,
} from './filter-actor-resolver.port.js';

/** Предохранитель глубины рекурсивного CTE по дереву подразделений. */
const MAX_DEPTH = 32;

/**
 * Реализация `FILTER_ACTOR_RESOLVER` (#1319, ADR-0012):
 * зависит только от `PrismaService` (без кросс-модульных импортов и циклов DI).
 *
 * Безопасность:
 * - Токены `department`, `department_head`, `role` требуют `Permission.DIRECTORY_READ`
 *   (иначе 403 `FORBIDDEN` — защита от перебора состава отделов/ролей).
 * - В `department` и `role` попадают только активные управленческие подразделения
 *   (`kind = 'management' AND is_active = true`) и активные сотрудники (`status = 'active'`).
 * - Явный `{ kind: 'user', id }` возвращается как есть (включая уволенных, для поиска истории).
 */
@Injectable()
export class FilterActorResolverProvider implements FilterActorResolver {
  constructor(private readonly prisma: PrismaService) {}

  async resolveTokens(
    actor: AuthUser,
    tokens: readonly ActorToken[],
  ): Promise<ResolvedActorResult> {
    if (tokens.length === 0) return EMPTY_RESOLVED_ACTORS;

    const needsDirectory = tokens.some(
      (t) => t.kind === 'department' || t.kind === 'department_head' || t.kind === 'role',
    );
    if (needsDirectory && !actor.permissions.includes(Permission.DIRECTORY_READ)) {
      throw DomainException.forbidden('Directory read permission is required for org filters');
    }

    const userIdsByToken = new Map<string, string[]>();
    const deptIdsByToken = new Map<string, string[]>();

    const deptTokens: Extract<ActorToken, { kind: 'department' }>[] = [];
    const headTokens: Extract<ActorToken, { kind: 'department_head' }>[] = [];
    const roleTokens: Extract<ActorToken, { kind: 'role' }>[] = [];

    for (const token of tokens) {
      const key = actorTokenKey(token);
      if (userIdsByToken.has(key)) continue;
      switch (token.kind) {
        case 'me':
          userIdsByToken.set(key, [actor.id]);
          break;
        case 'user':
          userIdsByToken.set(key, [token.id]);
          break;
        case 'department':
          userIdsByToken.set(key, []);
          deptIdsByToken.set(key, []);
          deptTokens.push(token);
          break;
        case 'department_head':
          userIdsByToken.set(key, []);
          headTokens.push(token);
          break;
        case 'role':
          userIdsByToken.set(key, []);
          roleTokens.push(token);
          break;
      }
    }

    await Promise.all([
      this.resolveDepartments(deptTokens, userIdsByToken, deptIdsByToken),
      this.resolveDepartmentHeads(headTokens, userIdsByToken),
      this.resolveRoles(roleTokens, userIdsByToken),
    ]);

    return { userIdsByToken, deptIdsByToken };
  }

  /** Один рекурсивный CTE для всех `department`-токенов (с подотделами и без). */
  private async resolveDepartments(
    tokens: readonly Extract<ActorToken, { kind: 'department' }>[],
    userIdsByToken: Map<string, string[]>,
    deptIdsByToken: Map<string, string[]>,
  ): Promise<void> {
    if (tokens.length === 0) return;

    const rootIds = [...new Set(tokens.map((t) => t.id))];
    const subtreeRows = await this.prisma.$queryRaw<
      { rootId: string; deptId: string; depth: number }[]
    >(Prisma.sql`
      WITH RECURSIVE tree(root_id, id, depth, visited) AS (
        SELECT d.id, d.id, 0, ARRAY[d.id]
        FROM departments d
        WHERE d.id = ANY(${rootIds}::uuid[])
          AND d.is_active = true
          AND d.kind = 'management'
        UNION ALL
        SELECT t.root_id, c.id, t.depth + 1, t.visited || c.id
        FROM departments c
        JOIN tree t ON c.parent_id = t.id
        WHERE t.depth < ${MAX_DEPTH}
          AND c.is_active = true
          AND c.kind = 'management'
          AND NOT (c.id = ANY(t.visited))
      )
      SELECT root_id::text AS "rootId", id::text AS "deptId", depth
      FROM tree
    `);

    const directDepts = new Map<string, Set<string>>();
    const allDepts = new Map<string, Set<string>>();
    const everyDeptId = new Set<string>();

    for (const row of subtreeRows) {
      everyDeptId.add(row.deptId);
      if (row.depth === 0) {
        const set = directDepts.get(row.rootId) ?? new Set<string>();
        set.add(row.deptId);
        directDepts.set(row.rootId, set);
      }
      const sub = allDepts.get(row.rootId) ?? new Set<string>();
      sub.add(row.deptId);
      allDepts.set(row.rootId, sub);
    }

    const usersByDept = new Map<string, string[]>();
    if (everyDeptId.size > 0) {
      const userRows = await this.prisma.$queryRaw<{ id: string; deptId: string }[]>(Prisma.sql`
        SELECT u.id::text AS id, u.department_id::text AS "deptId"
        FROM users u
        WHERE u.status = 'active'
          AND u.department_id = ANY(${[...everyDeptId]}::uuid[])
      `);
      for (const u of userRows) {
        const arr = usersByDept.get(u.deptId) ?? [];
        arr.push(u.id);
        usersByDept.set(u.deptId, arr);
      }
    }

    for (const token of tokens) {
      const key = actorTokenKey(token);
      const depts = token.includeSubdepartments
        ? [...(allDepts.get(token.id) ?? [])]
        : [...(directDepts.get(token.id) ?? [])];
      deptIdsByToken.set(key, depts);
      const uids = new Set<string>();
      for (const did of depts) {
        for (const uid of usersByDept.get(did) ?? []) uids.add(uid);
      }
      userIdsByToken.set(key, [...uids]);
    }
  }

  /** Разворачивает `department_head` в активного руководителя (`departments.head_id`). */
  private async resolveDepartmentHeads(
    tokens: readonly Extract<ActorToken, { kind: 'department_head' }>[],
    userIdsByToken: Map<string, string[]>,
  ): Promise<void> {
    if (tokens.length === 0) return;
    const deptIds = [...new Set(tokens.map((t) => t.id))];
    const rows = await this.prisma.$queryRaw<{ deptId: string; headId: string }[]>(Prisma.sql`
      SELECT d.id::text AS "deptId", d.head_id::text AS "headId"
      FROM departments d
      JOIN users u ON u.id = d.head_id AND u.status = 'active'
      WHERE d.id = ANY(${deptIds}::uuid[])
        AND d.is_active = true
        AND d.kind = 'management'
        AND d.head_id IS NOT NULL
    `);
    const map = new Map(rows.map((r) => [r.deptId, r.headId]));
    for (const token of tokens) {
      const head = map.get(token.id);
      userIdsByToken.set(actorTokenKey(token), head ? [head] : []);
    }
  }

  /** Один запрос по ролям с учётом наследования через управленческие подразделения. */
  private async resolveRoles(
    tokens: readonly Extract<ActorToken, { kind: 'role' }>[],
    userIdsByToken: Map<string, string[]>,
  ): Promise<void> {
    if (tokens.length === 0) return;
    const roleIds = [...new Set(tokens.map((t) => t.id))];
    const rows = await this.prisma.$queryRaw<{ roleId: string; userId: string }[]>(Prisma.sql`
      WITH RECURSIVE subtree(role_id, dept_id, depth, visited) AS (
        SELECT dr.role_id, d.id, 0, ARRAY[d.id]
        FROM department_roles dr
        JOIN departments d ON d.id = dr.department_id AND d.is_active = true AND d.kind = 'management'
        JOIN roles r ON r.id = dr.role_id AND r.code <> 'admin'
        WHERE dr.role_id = ANY(${roleIds}::uuid[])
        UNION ALL
        SELECT s.role_id, c.id, s.depth + 1, s.visited || c.id
        FROM departments c
        JOIN subtree s ON c.parent_id = s.dept_id
        WHERE s.depth < ${MAX_DEPTH}
          AND c.is_active = true
          AND c.kind = 'management'
          AND NOT (c.id = ANY(s.visited))
      )
      SELECT DISTINCT ur.role_id::text AS "roleId", u.id::text AS "userId"
      FROM user_roles ur
      JOIN users u ON u.id = ur.user_id AND u.status = 'active'
      WHERE ur.role_id = ANY(${roleIds}::uuid[])
      UNION
      SELECT DISTINCT s.role_id::text AS "roleId", u.id::text AS "userId"
      FROM subtree s
      JOIN users u ON u.department_id = s.dept_id AND u.status = 'active'
    `);

    const byRole = new Map<string, string[]>();
    for (const r of rows) {
      const list = byRole.get(r.roleId) ?? [];
      list.push(r.userId);
      byRole.set(r.roleId, list);
    }
    for (const token of tokens) {
      userIdsByToken.set(actorTokenKey(token), byRole.get(token.id) ?? []);
    }
  }
}
