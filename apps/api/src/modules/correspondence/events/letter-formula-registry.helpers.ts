import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionRunner } from '../../../core/database/transaction-runner.js';
import type { LetterFormulaService } from '../letters/letter-formula.service.js';

/** Размер транзакционной пачки пересчёта писем (укладывается << 10с). */
export const LETTER_FORMULA_HOST_BATCH = 25;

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
    await txRunner.run(async (tx) => {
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
    await txRunner.run(async (tx) => {
      for (const row of batch) {
        await formulas.recalcCells(tx, actorId, row.id, [], 1);
      }
    });
    if (batch.length < LETTER_FORMULA_HOST_BATCH) break;
    afterId = batch[batch.length - 1]!.id;
  }
}

/** Рематериализует `default_formula` писем, связанных с изменившим видимость проектом или задачей. */
export async function materializeLettersBySourceRef(
  txRunner: TransactionRunner,
  formulas: LetterFormulaService,
  typeIds: readonly string[],
  sourceKind: 'project' | 'task',
  sourceId: string,
  actorId: string | null,
): Promise<void> {
  if (typeIds.length === 0 || typeof txRunner.read !== 'function') return;
  let afterId: string | undefined;
  while (true) {
    const afterSql = afterId ? Prisma.sql`AND id > ${afterId}::uuid` : Prisma.empty;
    const matchSql =
      sourceKind === 'project'
        ? Prisma.sql`(project_id = ${sourceId}::uuid OR EXISTS (SELECT 1 FROM jsonb_each_text(custom_fields) kv WHERE kv.value = ${sourceId}))`
        : Prisma.sql`EXISTS (SELECT 1 FROM jsonb_each_text(custom_fields) kv WHERE kv.value = ${sourceId})`;
    const batch = await txRunner.read(
      (tx) =>
        tx.$queryRaw<{ id: string; typeId: string }[]>`
        SELECT id::text AS id, type_id::text AS "typeId" FROM letters
        WHERE deleted_at IS NULL AND type_id = ANY(${[...typeIds]}::uuid[]) ${afterSql} AND ${matchSql}
        ORDER BY id ASC LIMIT ${LETTER_FORMULA_HOST_BATCH}`,
    );
    if (batch.length === 0) break;
    await txRunner.run(async (tx) => {
      for (const row of batch) {
        await formulas.materializeBindings(tx, actorId, row.id, row.typeId);
      }
    });
    if (batch.length < LETTER_FORMULA_HOST_BATCH) break;
    afterId = batch[batch.length - 1]!.id;
  }
}
