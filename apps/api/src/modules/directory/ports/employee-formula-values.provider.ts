import { Injectable } from '@nestjs/common';
import type { CustomFieldValues } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type {
  EmployeeFormulaRecord,
  EmployeeFormulaValues,
} from './employee-formula-values.port.js';

/** Предохранитель глубины дерева управленческих подразделений (канон `RoleMembershipProvider`). */
const MAX_DEPT_DEPTH = 32;
/** Проверка формата UUID: мусорные строки не уходят в `::uuid[]` PostgreSQL. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Реализация пакетного read-порта `EMPLOYEE_FORMULA_VALUES` (#1808 Р4):
 * загружает профили, кастомные поля карточки сотрудника и эффективные роли
 * (прямые `user_roles` ∪ управленческое дерево `department_roles`) за 2 батч-запроса.
 * Читает любых сотрудников независимо от `UserStatus` (уволенный автор старой заявки
 * сохраняет ФИО/отдел/`status='inactive'`, а его эффективные роли пусты `[]`);
 * `passwordHash` в выборку никогда не включается.
 */
@Injectable()
export class EmployeeFormulaValuesProvider implements EmployeeFormulaValues {
  constructor(private readonly prisma: PrismaService) {}

  async loadProfiles(
    userIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, EmployeeFormulaRecord>> {
    const unique = [...new Set(userIds.filter((id) => UUID_RE.test(id)))];
    const result = new Map<string, EmployeeFormulaRecord>();
    if (unique.length === 0) return result;
    const db = tx ?? this.prisma;

    const [users, roleRows] = await Promise.all([
      db.user.findMany({
        where: { id: { in: unique } },
        select: {
          id: true,
          displayName: true,
          firstName: true,
          lastName: true,
          middleName: true,
          email: true,
          mobilePhone: true,
          city: true,
          officeLocation: true,
          workdayStart: true,
          gender: true,
          status: true,
          isRemote: true,
          workRate: true,
          hiredAt: true,
          birthDate: true,
          departmentId: true,
          managerId: true,
          customFields: true,
          department: { select: { name: true } },
          position: { select: { name: true } },
        },
      }),
      this.loadRoleNamesBatch(db, unique),
    ]);

    const rolesByUser = new Map<string, string[]>();
    for (const row of roleRows) {
      const list = rolesByUser.get(row.userId) ?? [];
      list.push(row.roleName);
      rolesByUser.set(row.userId, list);
    }

    for (const user of users) {
      // Пустая или неположительная ставка трактуется как полная `1.0` (вердикт В5).
      const workRate = user.workRate !== null && user.workRate > 0 ? user.workRate : 1;
      result.set(user.id, {
        id: user.id,
        values: (user.customFields ?? {}) as CustomFieldValues,
        system: {
          displayName: user.displayName,
          firstName: user.firstName,
          lastName: user.lastName,
          middleName: user.middleName ?? null,
          email: user.email,
          mobilePhone: user.mobilePhone ?? null,
          city: user.city ?? null,
          officeLocation: user.officeLocation ?? null,
          workdayStart: user.workdayStart ?? null,
          gender: user.gender ?? null,
          status: user.status,
          departmentName: user.department?.name ?? null,
          position: user.position?.name ?? null,
          isRemote: user.isRemote,
          workRate,
          hiredAt: user.hiredAt ? user.hiredAt.toISOString().slice(0, 10) : null,
          birthDate: user.birthDate ? user.birthDate.toISOString().slice(0, 10) : null,
          department: user.departmentId ?? null,
          manager: user.managerId ?? null,
          roles: rolesByUser.get(user.id) ?? [],
        },
      });
    }

    return result;
  }

  /**
   * Пакетный рекурсивный CTE эффективных названий ролей для массива сотрудников:
   * повторяет канон `RoleMembershipProvider.roleIdsCte` (`u.status = 'active'`,
   * только активные управленческие подразделения, защита `visited`, исключение
   * роли `admin` из наследования по подразделениям).
   */
  private loadRoleNamesBatch(
    db: PrismaService | TransactionClient,
    userIds: readonly string[],
  ): Promise<{ userId: string; roleName: string }[]> {
    return db.$queryRaw<{ userId: string; roleName: string }[]>(Prisma.sql`
      WITH RECURSIVE chain(user_id, dept_id, parent_id, depth, visited) AS (
        SELECT u.id, d.id, d.parent_id, 0, ARRAY[d.id]
        FROM users u
        JOIN departments d ON d.id = u.department_id
        WHERE u.id = ANY(${userIds}::uuid[])
          AND u.status = 'active'
          AND d.is_active
          AND d.kind = 'management'
        UNION ALL
        SELECT c.user_id, p.id, p.parent_id, c.depth + 1, c.visited || p.id
        FROM departments p
        JOIN chain c ON p.id = c.parent_id
        WHERE c.depth < ${MAX_DEPT_DEPTH}
          AND p.is_active
          AND p.kind = 'management'
          AND NOT (p.id = ANY(c.visited))
      ), user_role_pairs AS (
        SELECT ur.user_id, ur.role_id
        FROM user_roles ur
        JOIN users u ON u.id = ur.user_id
        WHERE ur.user_id = ANY(${userIds}::uuid[])
          AND u.status = 'active'
        UNION
        SELECT c.user_id, dr.role_id
        FROM department_roles dr
        JOIN chain c ON c.dept_id = dr.department_id
        JOIN departments d ON d.id = dr.department_id AND d.is_active AND d.kind = 'management'
        JOIN roles r ON r.id = dr.role_id AND r.code <> 'admin'
      )
      SELECT DISTINCT urp.user_id::text AS "userId", r.name AS "roleName"
      FROM user_role_pairs urp
      JOIN roles r ON r.id = urp.role_id
      ORDER BY "userId", "roleName"
    `);
  }
}
