import { Injectable } from '@nestjs/common';

import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../database/prisma.service.js';
import type { TransactionClient } from '../database/transaction-runner.js';
import { getOrLoadOrgRoleCache } from './org-role-cache.js';
import type { DepartmentRef, OrgStructureReader } from './org-structure.port.js';

/** Предохранитель глубины: дерево подразделений на порядок мельче. */
const MAX_DEPTH = 32;

/**
 * Реализация OrgStructureReader (ADR-0012): рекурсивные CTE по users
 * (manager_id) и departments (parent_id, head/deputy). Объём — штат
 * компании (~170), один запрос на чтение списка задач.
 */
@Injectable()
export class OrgStructureProvider implements OrgStructureReader {
  constructor(private readonly prisma: PrismaService) {}

  /** Все активные подчинённые сотрудника по оргструктуре и цепочке `manager_id`:
   *  для руководителя и дочерних отделов — весь активный состав, для заместителя
   *  в собственном отделе — без начальника и других заместителей того же отдела. */
  async subordinateIds(userId: string): Promise<string[]> {
    return getOrLoadOrgRoleCache(
      this.prisma,
      `org:sub:${userId}`,
      async () => {
        const rows = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
          WITH RECURSIVE
            own_head AS (
              SELECT d.id FROM departments d
              WHERE d.is_active AND d.kind = 'management' AND d.head_id = ${userId}::uuid
            ),
            own_deputy AS (
              SELECT d.id, d.head_id FROM departments d
              WHERE d.is_active AND d.kind = 'management'
                AND EXISTS (
                  SELECT 1 FROM department_deputies dd
                  WHERE dd.department_id = d.id AND dd.user_id = ${userId}::uuid
                )
            ),
            descendants AS (
              SELECT d.id FROM departments d
              WHERE d.is_active AND d.kind = 'management'
                AND (
                  d.parent_id IN (SELECT id FROM own_head)
                  OR d.parent_id IN (SELECT id FROM own_deputy)
                )
              UNION
              SELECT d.id FROM departments d JOIN descendants ds ON d.parent_id = ds.id
              WHERE d.is_active AND d.kind = 'management'
            ),
            full_depts AS (
              SELECT id FROM own_head
              UNION
              SELECT id FROM descendants
            ),
            chain AS (
              SELECT id FROM users WHERE manager_id = ${userId}::uuid
              UNION
              SELECT u.id FROM users u JOIN chain ON u.manager_id = chain.id
            )
          SELECT u.id FROM chain JOIN users u ON u.id = chain.id AND u.status = 'active'
          UNION
          SELECT u.id FROM users u
          WHERE u.status = 'active' AND u.department_id IN (SELECT id FROM full_depts)
          UNION
          SELECT u.id FROM own_deputy od
          JOIN users u ON u.department_id = od.id
          WHERE u.status = 'active'
            AND od.id NOT IN (SELECT id FROM full_depts)
            AND (od.head_id IS NULL OR u.id <> od.head_id)
            AND NOT EXISTS (
              SELECT 1 FROM department_deputies dd
              WHERE dd.department_id = od.id AND dd.user_id = u.id
            )
        `);
        return rows.map((r) => r.id).filter((id) => id !== userId);
      },
      (ids) => [...ids],
    );
  }

  /** Все активные сотрудники управленческого подразделения пользователя
   *  (`u.department_id = my_dept.id`; `head_id` из другого отдела намеренно не
   *  включается, чтобы не расширять доступ на задачи вышестоящих руководителей, #1961).
   *  При переданном `tx` обходит кэш (как `departmentOf`/`departmentAncestorIds`),
   *  чтобы не делить `inFlight` с пулом `this.prisma` и не кэшировать незакоммиченный снимок. */
  async departmentColleagueIds(userId: string, tx?: TransactionClient): Promise<string[]> {
    const load = async (): Promise<string[]> => {
      const rows = await this.db(tx).$queryRaw<{ id: string }[]>(Prisma.sql`
        WITH my_dept AS (
          SELECT d.id
          FROM users u
          JOIN departments d ON d.id = u.department_id
          WHERE u.id = ${userId}::uuid
            AND d.is_active
            AND d.kind = 'management'
        )
        SELECT u.id FROM users u
        WHERE u.status = 'active' AND u.department_id IN (SELECT id FROM my_dept)
      `);
      return rows.map((r) => r.id);
    };
    if (tx) return load();
    return getOrLoadOrgRoleCache(this.prisma, `org:peers:${userId}`, load, (ids) => [...ids]);
  }

  /** Управленческое подразделение сотрудника: юридические (`kind='legal'`)
   *  не участвуют — сводки и умолчания считаются по оргструктуре. */
  async departmentOf(userId: string, tx?: TransactionClient): Promise<string | null> {
    const load = async (): Promise<string | null> => {
      const row = await this.db(tx).user.findUnique({
        where: { id: userId },
        select: { department: { select: { id: true, kind: true, isActive: true } } },
      });
      const department = row?.department;
      if (!department || !department.isActive || department.kind !== 'management') return null;
      return department.id;
    };
    if (tx) return load();
    return getOrLoadOrgRoleCache(this.prisma, `org:dept:${userId}`, load);
  }

  /** Управленческие подразделения пачки сотрудников одним запросом (#1319):
   *  эквивалентно `departmentOf` без N+1 (исключает юридические и архивные отделы). */
  async departmentsOf(
    userIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, string | null>> {
    const uniqueIds = [...new Set(userIds)];
    if (uniqueIds.length === 0) return new Map();
    const rows = await this.db(tx).user.findMany({
      where: { id: { in: uniqueIds } },
      select: {
        id: true,
        department: { select: { id: true, kind: true, isActive: true } },
      },
    });
    const result = new Map<string, string | null>(uniqueIds.map((id) => [id, null]));
    for (const row of rows) {
      const dept = row.department;
      result.set(row.id, dept && dept.isActive && dept.kind === 'management' ? dept.id : null);
    }
    return result;
  }

  /** Цепочка активных управленческих подразделений от отдела сотрудника вверх
   *  (#1208): правило доступа БЗ на родительский отдел действует на подотделы. */
  async departmentAncestorIds(userId: string, tx?: TransactionClient): Promise<string[]> {
    const load = async (): Promise<string[]> => {
      const rows = await this.db(tx).$queryRaw<{ id: string }[]>(Prisma.sql`
        WITH RECURSIVE chain(id, parent_id, depth, visited) AS (
          SELECT d.id, d.parent_id, 0, ARRAY[d.id]
          FROM departments d
          JOIN users u ON u.department_id = d.id
          WHERE u.id = ${userId}::uuid
            AND d.is_active
            AND d.kind = 'management'
          UNION ALL
          SELECT p.id, p.parent_id, c.depth + 1, c.visited || p.id
          FROM departments p
          JOIN chain c ON p.id = c.parent_id
          WHERE c.depth < ${MAX_DEPTH}
            AND p.is_active
            AND p.kind = 'management'
            AND NOT (p.id = ANY(c.visited))
        )
        SELECT id FROM chain ORDER BY depth ASC
      `);
      return rows.map((row) => row.id);
    };
    if (tx) return load();
    return getOrLoadOrgRoleCache(this.prisma, `org:anc:${userId}`, load, (ids) => [...ids]);
  }

  async departmentRefs(ids: readonly string[], tx?: TransactionClient): Promise<DepartmentRef[]> {
    if (ids.length === 0) return [];
    return this.db(tx).department.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true, name: true, isActive: true },
    });
  }

  /** Руководители подразделений пачкой (#436): то же поле, что берёт
   *  `managerChainOf` (`head_id`), но без подъёма по дереву — «руководитель
   *  отмеченного подразделения». Архивное подразделение и уволенный
   *  руководитель пары не дают: задачу такому исполнителю не назначить. */
  async headsOf(
    departmentIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, string>> {
    if (departmentIds.length === 0) return new Map();
    const rows = await this.db(tx).department.findMany({
      where: {
        id: { in: [...new Set(departmentIds)] },
        isActive: true,
        // Только оргструктура компании: у юридических лиц «руководителя
        // подразделения» как получателя задания нет (как managerChainOf).
        kind: 'management',
        head: { is: { status: 'active' } },
      },
      select: { id: true, headId: true },
    });
    return new Map(rows.flatMap((row) => (row.headId ? [[row.id, row.headId] as const] : [])));
  }

  /**
   * Цепочка руководителей вверх (#441, ADR-0025 §3) — один рекурсивный CTE:
   * `dept_heads` для каждого подразделения даёт ближайшего руководителя вверх
   * по активной управленческой цепочке (уровень 0 — сам отдел); `walk` шагает
   * вверх: `manager_id`, иначе ближайший руководитель подразделения (пропуская
   * самого сотрудника — руководитель своего отдела поднимается к родительскому);
   * `visited` защищает от циклов, глубина ≤ 32. Наружу отдаются только АКТИВНЫЕ
   * руководители (уволенный не может быть решающим — шаг идёт выше), сам
   * сотрудник в цепочку не входит.
   */
  async managerChainOf(userId: string, tx?: TransactionClient): Promise<string[]> {
    const load = async (): Promise<string[]> => {
      const rows = await this.db(tx).$queryRaw<{ id: string }[]>(Prisma.sql`
        WITH RECURSIVE
          dept_heads(start_id, current_id, head_id, depth) AS (
            SELECT d.id, d.id, d.head_id, 0
            FROM departments d
            WHERE d.is_active AND d.kind = 'management'
            UNION ALL
            SELECT dh.start_id, p.id, p.head_id, dh.depth + 1
            FROM dept_heads dh
            JOIN departments cur ON cur.id = dh.current_id
            JOIN departments p ON p.id = cur.parent_id
            WHERE dh.depth < ${MAX_DEPTH}
              AND p.is_active AND p.kind = 'management'
          ),
          walk(id, manager_id, department_id, depth, visited) AS (
            SELECT u.id, u.manager_id, u.department_id, 0, ARRAY[u.id]
            FROM users u
            WHERE u.id = ${userId}::uuid
            UNION ALL
            SELECT u2.id, u2.manager_id, u2.department_id, w.depth + 1, w.visited || u2.id
            FROM walk w
            JOIN users u2 ON u2.id = COALESCE(
              w.manager_id,
              (SELECT dh.head_id FROM dept_heads dh
                WHERE dh.start_id = w.department_id AND dh.head_id IS NOT NULL
                  AND dh.head_id <> w.id
                ORDER BY dh.depth LIMIT 1)
            )
            WHERE w.depth < ${MAX_DEPTH} AND NOT (u2.id = ANY(w.visited))
          )
        SELECT w.id FROM walk w
        JOIN users u ON u.id = w.id AND u.status = 'active'
        WHERE w.depth > 0
        ORDER BY w.depth
      `);
      return rows.map((row) => row.id);
    };
    if (tx) return load();
    return getOrLoadOrgRoleCache(this.prisma, `org:mgrChain:${userId}`, load, (ids) => [...ids]);
  }

  /**
   * Ближайший активный руководитель пачки сотрудников (#433, В4): та же
   * логика, что `managerChainOf` (прямой `managerId` → активный руководитель
   * подразделения → родительского, пропуская самого сотрудника), но одной
   * рекурсией с `origin` — возвращается только первый активный на каждого.
   * Нет пары — руководителя нет (источник `manager_of` вакантен).
   */
  async managersOf(
    userIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, string>> {
    if (userIds.length === 0) return new Map();
    const ids = [...new Set(userIds)];
    const rows = await this.db(tx).$queryRaw<{ origin: string; managerId: string }[]>(Prisma.sql`
      WITH RECURSIVE
        dept_heads(start_id, current_id, head_id, depth) AS (
          SELECT d.id, d.id, d.head_id, 0
          FROM departments d
          WHERE d.is_active AND d.kind = 'management'
          UNION ALL
          SELECT dh.start_id, p.id, p.head_id, dh.depth + 1
          FROM dept_heads dh
          JOIN departments cur ON cur.id = dh.current_id
          JOIN departments p ON p.id = cur.parent_id
          WHERE dh.depth < ${MAX_DEPTH}
            AND p.is_active AND p.kind = 'management'
        ),
        walk(origin, id, manager_id, department_id, depth, visited) AS (
          SELECT u.id, u.id, u.manager_id, u.department_id, 0, ARRAY[u.id]
          FROM users u
          WHERE u.id = ANY(ARRAY[${Prisma.join(ids)}]::uuid[])
          UNION ALL
          SELECT w.origin, u2.id, u2.manager_id, u2.department_id, w.depth + 1, w.visited || u2.id
          FROM walk w
          JOIN users u2 ON u2.id = COALESCE(
            w.manager_id,
            (SELECT dh.head_id FROM dept_heads dh
              WHERE dh.start_id = w.department_id AND dh.head_id IS NOT NULL
                AND dh.head_id <> w.id
              ORDER BY dh.depth LIMIT 1)
          )
          WHERE w.depth < ${MAX_DEPTH} AND NOT (u2.id = ANY(w.visited))
        )
      SELECT DISTINCT ON (w.origin) w.origin AS "origin", w.id AS "managerId"
      FROM walk w
      JOIN users u ON u.id = w.id AND u.status = 'active'
      WHERE w.depth > 0
      ORDER BY w.origin, w.depth
    `);
    return new Map(rows.map((row) => [row.origin, row.managerId]));
  }

  private db(tx?: TransactionClient) {
    return tx ?? this.prisma;
  }
}
