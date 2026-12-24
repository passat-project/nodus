import { Prisma } from '../../../generated/prisma/client.js';
import type {
  TransactionClient,
  TransactionRunner,
} from '../../../core/database/transaction-runner.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { TaskFormulaService } from '../tasks/task-formula.service.js';

/** Размер транзакционной пачки пересчёта задач (укладывается << 10с). */
export const TASK_FORMULA_HOST_BATCH = 25;

/** Запускает транзакцию через `runRetryable` (с фолбэком на `run` для unit-моков). */
export function runTaskFormulaTx<T>(
  txRunner: TransactionRunner,
  fn: (tx: TransactionClient) => Promise<T>,
): Promise<T> {
  return typeof txRunner.runRetryable === 'function' ? txRunner.runRetryable(fn) : txRunner.run(fn);
}

/** Выполняет read-only выборку зависимостей через `txRunner.read` без write-транзакции. */
export function runTaskFormulaRead<T>(
  txRunner: TransactionRunner,
  fn: (tx: TransactionClient) => Promise<T>,
): Promise<T> {
  return typeof txRunner.read === 'function' ? txRunner.read(fn) : runTaskFormulaTx(txRunner, fn);
}

/** Пересчитывает отсортированный список задач пачками по 25 в `runRetryable`-транзакциях. */
export async function recalcTaskHostsBatched(
  txRunner: TransactionRunner,
  formulas: TaskFormulaService,
  hosts: readonly string[],
  actorId: string | null,
  depth = 1,
): Promise<void> {
  const sorted = [...new Set(hosts)].sort();
  for (let i = 0; i < sorted.length; i += TASK_FORMULA_HOST_BATCH) {
    const batch = sorted.slice(i, i + TASK_FORMULA_HOST_BATCH);
    await runTaskFormulaTx(txRunner, async (tx) => {
      for (const hostId of batch) {
        await formulas.recalcCells(tx, actorId, hostId, [], depth);
      }
    });
  }
}

/**
 * Возвращает ID ссылочных атрибутов указанного типа (`task` или `project`) через порт
 * `CustomFieldRegistry` (I3 — без прямого SQL к `field_definitions`).
 */
export async function resolveRefFieldIdsFromRegistry(
  customFields: CustomFieldRegistry | undefined,
  sourceKind: 'task' | 'project',
  tx?: TransactionClient,
): Promise<string[]> {
  if (!customFields || typeof customFields.definitions !== 'function') return [];
  const definitions = await customFields.definitions({}, tx);
  return definitions.filter((def) => def.type === sourceKind).map((def) => def.id);
}

/** Строит GIN-совместимый SQL-предикат `@>` для поиска ссылки на `sourceId` в `tasks.custom_fields`. */
function buildCustomFieldRefMatchSql(refFieldIds: readonly string[], sourceId: string): Prisma.Sql {
  const clauses = refFieldIds.map(
    (fid) =>
      Prisma.sql`(custom_fields @> ${JSON.stringify({ [fid]: sourceId })}::jsonb OR custom_fields @> ${JSON.stringify({ [fid]: [sourceId] })}::jsonb)`,
  );
  return Prisma.sql`(${Prisma.join(clauses, ' OR ')})`;
}

/** Keyset-проход по `tasks` с дедупликацией `seen` и материализацией пачками по 25. */
async function runTaskRefKeyset(
  txRunner: TransactionRunner,
  formulas: TaskFormulaService,
  typeIds: readonly string[],
  matchSql: Prisma.Sql,
  actorId: string | null,
  seen: Set<string>,
): Promise<void> {
  if (typeIds.length === 0) return;
  let afterId: string | undefined;
  while (true) {
    const afterSql = afterId ? Prisma.sql`AND id > ${afterId}::uuid` : Prisma.empty;
    const batch = await txRunner.read(
      (tx) =>
        tx.$queryRaw<{ id: string; typeId: string }[]>`
        SELECT id::text AS id, type_id::text AS "typeId" FROM tasks
        WHERE deleted_at IS NULL AND type_id = ANY(${[...typeIds]}::uuid[]) ${afterSql} AND ${matchSql}
        ORDER BY id ASC LIMIT ${TASK_FORMULA_HOST_BATCH}`,
    );
    if (batch.length === 0) break;
    const fresh = batch.filter((row) => !seen.has(row.id));
    for (const row of fresh) seen.add(row.id);
    if (fresh.length > 0) {
      await runTaskFormulaTx(txRunner, async (tx) => {
        for (const row of fresh) {
          await formulas.materializeBindings(tx, actorId, row.id, { placeId: row.typeId });
        }
      });
    }
    if (batch.length < TASK_FORMULA_HOST_BATCH) break;
    afterId = batch[batch.length - 1]!.id;
  }
}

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
    await runTaskFormulaTx(txRunner, async (tx) => {
      for (const row of batch) {
        await formulas.materializeBindings(tx, actorId, row.id, { placeId: row.typeId });
      }
    });
    if (batch.length < TASK_FORMULA_HOST_BATCH) break;
    afterId = batch[batch.length - 1]!.id;
  }
}

/**
 * Рематериализует `default_formula` задач, связанных с задачей-источником (родитель или ссылка).
 * Поиск в `custom_fields` выполняется строго по GIN-предикату `@>` (без `jsonb_each`);
 * при отсутствии `refFieldIds` шаг по ссылкам безопасно пропускается без прямого SQL к `field_definitions` (I3).
 */
export async function materializeTasksByTaskRef(
  txRunner: TransactionRunner,
  formulas: TaskFormulaService,
  parentTypeIds: readonly string[],
  refTypeIds: readonly string[],
  taskId: string,
  actorId: string | null,
  refFieldIds?: readonly string[],
): Promise<void> {
  if (
    typeof txRunner.read !== 'function' ||
    (parentTypeIds.length === 0 && refTypeIds.length === 0)
  ) {
    return;
  }
  const seen = new Set<string>();
  if (parentTypeIds.length > 0) {
    await runTaskRefKeyset(
      txRunner,
      formulas,
      parentTypeIds,
      Prisma.sql`parent_id = ${taskId}::uuid`,
      actorId,
      seen,
    );
  }
  if (refTypeIds.length > 0 && refFieldIds && refFieldIds.length > 0) {
    await runTaskRefKeyset(
      txRunner,
      formulas,
      refTypeIds,
      buildCustomFieldRefMatchSql(refFieldIds, taskId),
      actorId,
      seen,
    );
  }
}

/**
 * Рематериализует `default_formula` задач проекта или задач со ссылкой на проект после смены видимости.
 * Поиск в `custom_fields` выполняется строго по GIN-предикату `@>` (без `jsonb_each`);
 * при отсутствии `refFieldIds` шаг по ссылкам безопасно пропускается без прямого SQL к `field_definitions` (I3).
 */
export async function materializeTasksByProjectRef(
  txRunner: TransactionRunner,
  formulas: TaskFormulaService,
  typeIds: readonly string[],
  projectId: string,
  actorId: string | null,
  refFieldIds?: readonly string[],
): Promise<void> {
  if (typeIds.length === 0 || typeof txRunner.read !== 'function') return;
  const seen = new Set<string>();
  await runTaskRefKeyset(
    txRunner,
    formulas,
    typeIds,
    Prisma.sql`project_id = ${projectId}::uuid`,
    actorId,
    seen,
  );
  if (refFieldIds && refFieldIds.length > 0) {
    await runTaskRefKeyset(
      txRunner,
      formulas,
      typeIds,
      buildCustomFieldRefMatchSql(refFieldIds, projectId),
      actorId,
      seen,
    );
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
    await runTaskFormulaTx(txRunner, async (tx) => {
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
