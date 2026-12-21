import { Prisma } from '../../generated/prisma/client.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';

/**
 * Снять место заместителя у сотрудников во всех узлах, кроме указанного
 * (#817): место зама одно на человека (`UNIQUE user_id`). Вызывается ДО
 * `setDeputies` — иначе чужой отдел держит строку, и запись либо падает,
 * либо (Prisma upsert) молча теряет назначение. `keepDepartmentId = null` —
 * при создании узла. Возвращает затронутые узлы (событие об изменении).
 */
export async function clearDeputiesBesidesQuery(
  userIds: readonly string[],
  keepDepartmentId: string | null,
  tx: TransactionClient,
): Promise<string[]> {
  if (userIds.length === 0) return [];
  const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT department_id AS id FROM department_deputies
    WHERE user_id = ANY(ARRAY[${Prisma.join([...userIds])}]::uuid[])
      AND (${keepDepartmentId}::uuid IS NULL OR department_id <> ${keepDepartmentId}::uuid)
    FOR UPDATE
  `);
  if (rows.length === 0) return [];
  await tx.departmentDeputy.deleteMany({
    where: {
      userId: { in: [...userIds] },
      ...(keepDepartmentId ? { departmentId: { not: keepDepartmentId } } : {}),
    },
  });
  return [...new Set(rows.map((row) => row.id))];
}

/**
 * Снять сотрудника с ролей главы и заместителя во всех подразделениях
 * (#923, #817): уволенный не может оставаться руководителем. Строки
 * читаются под `FOR UPDATE` — параллельная смена главы сериализуется.
 */
export async function clearHeadAndDeputyQuery(
  userId: string,
  tx: TransactionClient,
): Promise<{ id: string; head: boolean; deputy: boolean }[]> {
  const rows = await tx.$queryRaw<{ id: string; headId: string | null; deputy: boolean }[]>(
    Prisma.sql`
      SELECT d.id, d.head_id AS "headId",
             EXISTS (
               SELECT 1 FROM department_deputies dd
               WHERE dd.department_id = d.id AND dd.user_id = ${userId}::uuid
             ) AS deputy
      FROM departments d
      WHERE d.head_id = ${userId}::uuid
         OR EXISTS (
           SELECT 1 FROM department_deputies dd
           WHERE dd.department_id = d.id AND dd.user_id = ${userId}::uuid
         )
      FOR UPDATE OF d
    `,
  );
  if (rows.length === 0) return [];
  await tx.department.updateMany({ where: { headId: userId }, data: { headId: null } });
  await tx.departmentDeputy.deleteMany({ where: { userId } });
  return rows.map((row) => ({
    id: row.id,
    head: row.headId === userId,
    deputy: row.deputy,
  }));
}

/**
 * Снять роль главы с сотрудника во всех узлах, кроме указанного (#817):
 * один человек — глава только одного подразделения. Вызывается ДО записи
 * нового `head_id` (иначе уникальный индекс `departments_head_id_key`
 * отклонит UPDATE).
 */
export async function clearHeadBesidesQuery(
  userId: string,
  keepDepartmentId: string | null,
  tx: TransactionClient,
): Promise<string[]> {
  const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT id FROM departments
    WHERE head_id = ${userId}::uuid
      AND (${keepDepartmentId}::uuid IS NULL OR id <> ${keepDepartmentId}::uuid)
    FOR UPDATE
  `);
  if (rows.length === 0) return [];
  await tx.department.updateMany({
    where: {
      headId: userId,
      ...(keepDepartmentId ? { id: { not: keepDepartmentId } } : {}),
    },
    data: { headId: null },
  });
  return rows.map((row) => row.id);
}

/**
 * Снять сотрудника с ролей главы/заместителя только в ОДНОМ подразделении
 * (#923, перевод): один сотрудник — одно место в управленческой структуре.
 */
export async function clearLeadershipInQuery(
  departmentId: string,
  userId: string,
  tx: TransactionClient,
): Promise<{ head: boolean; deputy: boolean } | null> {
  const rows = await tx.$queryRaw<{ headId: string | null; deputy: boolean }[]>(Prisma.sql`
    SELECT d.head_id AS "headId",
           EXISTS (
             SELECT 1 FROM department_deputies dd
             WHERE dd.department_id = d.id AND dd.user_id = ${userId}::uuid
           ) AS deputy
    FROM departments d
    WHERE d.id = ${departmentId}::uuid
    FOR UPDATE OF d
  `);
  const row = rows[0];
  if (!row) return null;
  const head = row.headId === userId;
  const deputy = row.deputy;
  if (!head && !deputy) return null;
  if (head) {
    await tx.department.updateMany({
      where: { id: departmentId, headId: userId },
      data: { headId: null },
    });
  }
  if (deputy) {
    await tx.departmentDeputy.deleteMany({ where: { departmentId, userId } });
  }
  return { head, deputy };
}
