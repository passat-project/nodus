import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionRunner } from '../../../core/database/transaction-runner.js';
import type { TaskFormulaService } from '../tasks/task-formula.service.js';

/** Размер транзакционной пачки пересчёта задач (укладывается << 10с). */
export const TASK_FORMULA_HOST_BATCH = 25;

/** Рематериализует формулы привязки для живых задач указанных типов (keyset `id ASC`). */
export async function materializeTasksByTypeIds(
  txRunner: TransactionRunner,
  formulas: TaskFormulaService,
  typeIds: readonly string[],
  actorId: string | null,
): Promise<void> {
  if (typeIds.length === 0 || typeof txRunner.read !== 'function') return;
  let afterId: string | undefined;
  while (true) {
    const batch = await txRunner.read((tx) =>
      tx.task.findMany({
        where: {
          deletedAt: null,
          typeId: { in: [...typeIds] },
          ...(afterId ? { id: { gt: afterId } } : {}),
        },
        select: { id: true, typeId: true },
        orderBy: { id: 'asc' },
        take: TASK_FORMULA_HOST_BATCH,
      }),
    );
    if (batch.length === 0) break;
    await txRunner.run(async (tx) => {
      for (const row of batch) {
        await formulas.materializeBindings(tx, actorId, row.id, { placeId: row.typeId });
      }
    });
    if (batch.length < TASK_FORMULA_HOST_BATCH) break;
    afterId = batch[batch.length - 1]!.id;
  }
}

/** Рематериализует `default_formula` задач, связанных с задачей-источником (родитель или ссылка). */
export async function materializeTasksByTaskRef(
  txRunner: TransactionRunner,
  formulas: TaskFormulaService,
  parentTypeIds: readonly string[],
  refTypeIds: readonly string[],
  taskId: string,
  actorId: string | null,
): Promise<void> {
  if (
    typeof txRunner.read !== 'function' ||
    (parentTypeIds.length === 0 && refTypeIds.length === 0)
  ) {
    return;
  }
  let afterId: string | undefined;
  while (true) {
    const afterSql = afterId ? Prisma.sql`AND id > ${afterId}::uuid` : Prisma.empty;
    const conds: Prisma.Sql[] = [];
    if (parentTypeIds.length > 0) {
      conds.push(
        Prisma.sql`(parent_id = ${taskId}::uuid AND type_id = ANY(${[...parentTypeIds]}::uuid[]))`,
      );
    }
    if (refTypeIds.length > 0) {
      conds.push(
        Prisma.sql`(type_id = ANY(${[...refTypeIds]}::uuid[]) AND EXISTS (SELECT 1 FROM jsonb_each_text(custom_fields) kv WHERE kv.value = ${taskId}))`,
      );
    }
    const batch = await txRunner.read(
      (tx) =>
        tx.$queryRaw<{ id: string; typeId: string }[]>`
        SELECT id::text AS id, type_id::text AS "typeId" FROM tasks
        WHERE deleted_at IS NULL ${afterSql} AND (${Prisma.join(conds, ' OR ')})
        ORDER BY id ASC LIMIT ${TASK_FORMULA_HOST_BATCH}`,
    );
    if (batch.length === 0) break;
    await txRunner.run(async (tx) => {
      for (const row of batch) {
        await formulas.materializeBindings(tx, actorId, row.id, { placeId: row.typeId });
      }
    });
    if (batch.length < TASK_FORMULA_HOST_BATCH) break;
    afterId = batch[batch.length - 1]!.id;
  }
}

/** Рематериализует `default_formula` задач проекта или задач со ссылкой на проект после смены видимости. */
export async function materializeTasksByProjectRef(
  txRunner: TransactionRunner,
  formulas: TaskFormulaService,
  typeIds: readonly string[],
  projectId: string,
  actorId: string | null,
): Promise<void> {
  if (typeIds.length === 0 || typeof txRunner.read !== 'function') return;
  let afterId: string | undefined;
  while (true) {
    const afterSql = afterId ? Prisma.sql`AND id > ${afterId}::uuid` : Prisma.empty;
    const batch = await txRunner.read(
      (tx) =>
        tx.$queryRaw<{ id: string; typeId: string }[]>`
        SELECT id::text AS id, type_id::text AS "typeId" FROM tasks
        WHERE deleted_at IS NULL AND type_id = ANY(${[...typeIds]}::uuid[]) ${afterSql}
          AND (project_id = ${projectId}::uuid OR EXISTS (SELECT 1 FROM jsonb_each_text(custom_fields) kv WHERE kv.value = ${projectId}))
        ORDER BY id ASC LIMIT ${TASK_FORMULA_HOST_BATCH}`,
    );
    if (batch.length === 0) break;
    await txRunner.run(async (tx) => {
      for (const row of batch) {
        await formulas.materializeBindings(tx, actorId, row.id, { placeId: row.typeId });
      }
    });
    if (batch.length < TASK_FORMULA_HOST_BATCH) break;
    afterId = batch[batch.length - 1]!.id;
  }
}

/**
 * Пересчитывает собственные `formula_cells` живых задач проекта (keyset `id ASC`):
 * при переводе проекта в секретный задачи теряют фоновый доступ к ВПР по строкам
 * этого проекта и обязаны очистить материализованные значения.
 */
export async function recalcTaskFormulaCellsInProject(
  txRunner: TransactionRunner,
  formulas: TaskFormulaService,
  projectId: string,
  actorId: string | null,
): Promise<void> {
  if (typeof txRunner.read !== 'function') return;
  let afterId: string | undefined;
  while (true) {
    const afterSql = afterId ? Prisma.sql`AND t.id > ${afterId}::uuid` : Prisma.empty;
    const batch = await txRunner.read(
      (tx) =>
        tx.$queryRaw<{ id: string }[]>`
        SELECT t.id::text AS id FROM tasks t
        WHERE t.deleted_at IS NULL AND t.project_id = ${projectId}::uuid ${afterSql}
          AND EXISTS (
            SELECT 1 FROM formula_cells fc
            WHERE fc.host_kind = 'task' AND fc.host_id = t.id
          )
        ORDER BY t.id ASC LIMIT ${TASK_FORMULA_HOST_BATCH}`,
    );
    if (batch.length === 0) break;
    await txRunner.run(async (tx) => {
      for (const row of batch) {
        await formulas.recalcCells(tx, actorId, row.id, [], 1, {
          includeActorForOwnHost: false,
        });
      }
    });
    if (batch.length < TASK_FORMULA_HOST_BATCH) break;
    afterId = batch[batch.length - 1]!.id;
  }
}
