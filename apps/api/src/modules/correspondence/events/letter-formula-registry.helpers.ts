import { Prisma } from '../../../generated/prisma/client.js';
import type {
  TransactionClient,
  TransactionRunner,
} from '../../../core/database/transaction-runner.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import type { LetterFormulaService } from '../letters/letter-formula.service.js';

/** Размер транзакционной пачки пересчёта писем (укладывается << 10с). */
export const LETTER_FORMULA_HOST_BATCH = 25;

/** Запускает транзакцию через `runRetryable` (с фолбэком на `run` для unit-моков). */
export function runLetterFormulaTx<T>(
  txRunner: TransactionRunner,
  fn: (tx: TransactionClient) => Promise<T>,
): Promise<T> {
  return typeof txRunner.runRetryable === 'function' ? txRunner.runRetryable(fn) : txRunner.run(fn);
}

/** Выполняет read-only выборку зависимостей через `txRunner.read` без write-транзакции. */
export function runLetterFormulaRead<T>(
  txRunner: TransactionRunner,
  fn: (tx: TransactionClient) => Promise<T>,
): Promise<T> {
  return typeof txRunner.read === 'function' ? txRunner.read(fn) : runLetterFormulaTx(txRunner, fn);
}

/** Возвращает ID ссылочных кастомных атрибутов указанного типа (`project|task|node|registry_row`). */
export async function resolveSourceRefFieldIds(
  customFields: CustomFieldRegistry | undefined,
  sourceKind: 'project' | 'task' | 'node' | 'registry_row',
): Promise<string[]> {
  if (!customFields || typeof customFields.definitions !== 'function') return [];
  const defs = await customFields.definitions();
  return defs.filter((def) => def.type === sourceKind).map((def) => def.id);
}

/** Рематериализует `default_formula` писем для одного source-события через GIN `@>` (O(1) без полей). */
export async function materializeForRefSource(
  deps: {
    txRunner: TransactionRunner;
    formulas: LetterFormulaService;
    cells: FormulaCells;
    customFields?: CustomFieldRegistry;
  },
  sourceKind: 'task' | 'node' | 'registry_row',
  sourceId: string,
  actorId: string | null,
): Promise<void> {
  if (!deps.cells.bindingTargetsForChange) return;
  const refFieldIds = await resolveSourceRefFieldIds(deps.customFields, sourceKind);
  if (refFieldIds.length === 0) return;
  const targets = await deps.cells.bindingTargetsForChange({
    targetKind: 'process_type',
    sourceKind: 'ref',
  });
  await materializeLettersBySourceRef(
    deps.txRunner,
    deps.formulas,
    targets.map((t) => t.targetId),
    sourceKind,
    sourceId,
    actorId,
    refFieldIds,
  );
}

/** Пересчитывает отсортированный список писем батчами по 25 в `runRetryable`-транзакциях. */
export async function recalcLetterHostsBatched(
  txRunner: TransactionRunner,
  formulas: LetterFormulaService,
  hosts: readonly string[],
  actorId: string | null,
  depth = 1,
): Promise<void> {
  const sorted = [...new Set(hosts)].sort();
  for (let i = 0; i < sorted.length; i += LETTER_FORMULA_HOST_BATCH) {
    const batch = sorted.slice(i, i + LETTER_FORMULA_HOST_BATCH);
    await runLetterFormulaTx(txRunner, async (tx) => {
      for (const hostId of batch) {
        await formulas.recalcCells(tx, actorId, hostId, [], depth);
      }
    });
  }
}

/** Рематериализует формулы привязки для живых писем указанных типов (keyset `id ASC`). */
export async function materializeLetterTypes(
  txRunner: TransactionRunner,
  formulas: LetterFormulaService,
  typeIds: readonly string[],
  actorId: string | null,
): Promise<void> {
  if (typeIds.length === 0 || typeof txRunner.read !== 'function') return;
  let afterId: string | undefined;
  while (true) {
    const batch = await txRunner.read((tx) =>
      tx.letter.findMany({
        where: {
          deletedAt: null,
          typeId: { in: [...typeIds] },
          ...(afterId ? { id: { gt: afterId } } : {}),
        },
        select: { id: true, typeId: true },
        orderBy: { id: 'asc' },
        take: LETTER_FORMULA_HOST_BATCH,
      }),
    );
    if (batch.length === 0) break;
    await runLetterFormulaTx(txRunner, async (tx) => {
      for (const row of batch) {
        await formulas.materializeBindings(tx, actorId, row.id, row.typeId);
      }
    });
    if (batch.length < LETTER_FORMULA_HOST_BATCH) break;
    afterId = batch[batch.length - 1]!.id;
  }
}

/**
 * Пересчитывает собственные `formula_cells` всех не удалённых писем проекта (keyset `id ASC`):
 * при переводе проекта в секретный письма с `project_id = projectId` теряют доступ к задачам,
 * папкам и реестрам проекта и должны очистить материализованные ячейки.
 */
export async function recalcLetterFormulaCellsInProject(
  txRunner: TransactionRunner,
  formulas: LetterFormulaService,
  projectId: string,
  actorId: string | null,
): Promise<void> {
  if (typeof txRunner.read !== 'function') return;
  let afterId: string | undefined;
  while (true) {
    const afterSql = afterId ? Prisma.sql`AND l.id > ${afterId}::uuid` : Prisma.empty;
    const batch = await txRunner.read(
      (tx) =>
        tx.$queryRaw<{ id: string }[]>`
        SELECT l.id::text AS id FROM letters l
        WHERE l.deleted_at IS NULL AND l.project_id = ${projectId}::uuid ${afterSql}
          AND EXISTS (
            SELECT 1 FROM formula_cells fc
            WHERE fc.host_kind = 'letter' AND fc.host_id = l.id
          )
        ORDER BY l.id ASC LIMIT ${LETTER_FORMULA_HOST_BATCH}`,
    );
    if (batch.length === 0) break;
    await runLetterFormulaTx(txRunner, async (tx) => {
      for (const row of batch) {
        await formulas.recalcCells(tx, actorId, row.id, [], 1);
      }
    });
    if (batch.length < LETTER_FORMULA_HOST_BATCH) break;
    afterId = batch[batch.length - 1]!.id;
  }
}

/**
 * Рематериализует `default_formula` писем, ссылающихся на изменившуюся запись-источник.
 * Поиск в `custom_fields` выполняется строго по GIN-индексному предикату `@>` для
 * конкретных `refFieldIds` типа `sourceKind`; при отсутствии ссылочных полей — O(1).
 */
export async function materializeLettersBySourceRef(
  txRunner: TransactionRunner,
  formulas: LetterFormulaService,
  typeIds: readonly string[],
  sourceKind: 'project' | 'task' | 'node' | 'registry_row',
  sourceId: string,
  actorId: string | null,
  refFieldIds: readonly string[] = [],
): Promise<void> {
  if (typeIds.length === 0 || typeof txRunner.read !== 'function') return;
  if (sourceKind !== 'project' && refFieldIds.length === 0) return;
  const seen = new Set<string>();
  const runKeyset = async (matchSql: Prisma.Sql): Promise<void> => {
    let afterId: string | undefined;
    while (true) {
      const afterSql = afterId ? Prisma.sql`AND id > ${afterId}::uuid` : Prisma.empty;
      const batch = await txRunner.read(
        (tx) =>
          tx.$queryRaw<{ id: string; typeId: string }[]>`
          SELECT id::text AS id, type_id::text AS "typeId" FROM letters
          WHERE deleted_at IS NULL AND type_id = ANY(${[...typeIds]}::uuid[]) ${afterSql} AND ${matchSql}
          ORDER BY id ASC LIMIT ${LETTER_FORMULA_HOST_BATCH}`,
      );
      if (batch.length === 0) break;
      const fresh = batch.filter((row) => !seen.has(row.id));
      for (const row of fresh) seen.add(row.id);
      if (fresh.length > 0) {
        await runLetterFormulaTx(txRunner, async (tx) => {
          for (const row of fresh) {
            await formulas.materializeBindings(tx, actorId, row.id, row.typeId);
          }
        });
      }
      if (batch.length < LETTER_FORMULA_HOST_BATCH) break;
      afterId = batch[batch.length - 1]!.id;
    }
  };
  // Разделяем индексный поиск по `project_id` и GIN-поиск `@>` по `custom_fields`.
  if (sourceKind === 'project') {
    await runKeyset(Prisma.sql`project_id = ${sourceId}::uuid`);
  }
  if (refFieldIds.length > 0) {
    const clauses = refFieldIds.map(
      (fid) =>
        Prisma.sql`(custom_fields @> ${JSON.stringify({ [fid]: sourceId })}::jsonb OR custom_fields @> ${JSON.stringify({ [fid]: [sourceId] })}::jsonb)`,
    );
    await runKeyset(Prisma.sql`(${Prisma.join(clauses, ' OR ')})`);
  }
}

/** Ключи `cf.<uuid>` изменённых атрибутов в событии (канон ADR-0029). */
export function changedFormulaFieldIds(fields: readonly string[]): string[] {
  return fields
    .filter((field) => field.startsWith('cf.'))
    .map((field) => field.slice('cf.'.length));
}

/** Номера изменённых атрибутов и глубина ячейки-источника (аккумулятор Р8). */
export async function sourceFormulaNumbers(
  cells: FormulaCells,
  hostKind: 'task' | 'project' | 'node',
  hostId: string,
  fieldIds: readonly string[],
  tx: TransactionClient,
): Promise<{ numbers: number[]; depth: number }> {
  const numbers: number[] = [];
  let depth = 0;
  for (const fieldId of fieldIds) {
    const number = await cells.numberByDefinitionId(fieldId, tx);
    if (number === null) continue;
    numbers.push(number);
    const cellDepth = await cells.depthOf(hostKind, hostId, fieldId, tx);
    if (cellDepth !== null) depth = Math.max(depth, cellDepth);
  }
  return { numbers, depth };
}

/** Письма, зависящие от значений записи-источника (`v:<kind>:<id>:<n>`). */
export async function letterHostsByValues(
  cells: FormulaCells,
  hostKind: 'task' | 'project' | 'node',
  hostId: string,
  numbers: readonly number[],
  tx: TransactionClient,
): Promise<string[]> {
  if (numbers.length === 0) return [];
  const refs = await cells.dependentCellsByValues(hostKind, hostId, numbers, tx);
  return [...new Set(refs.filter((cell) => cell.hostKind === 'letter').map((cell) => cell.hostId))];
}

/** Письма, зависящие от системных полей источника (`system:<kind>:<id>`). */
export async function letterHostsBySystem(
  cells: FormulaCells,
  hostKind: 'task' | 'project' | 'node',
  hostId: string,
  tx: TransactionClient,
): Promise<string[]> {
  const refs = await cells.dependentCellsByDepKey(`system:${hostKind}:${hostId}`, tx);
  return [...new Set(refs.filter((cell) => cell.hostKind === 'letter').map((cell) => cell.hostId))];
}
