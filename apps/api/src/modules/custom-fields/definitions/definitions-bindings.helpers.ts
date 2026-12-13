import type { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { BindingRowKind } from './binding-targets.js';

/** Идемпотентная привязка системных атрибутов каталога с опциональными
 *  `numberOnCreate` и `defaultFormula` (#557): не перезаписывает уже настроенную формулу. */
export async function ensureFieldBindingConfigs(
  db: Pick<TransactionClient, 'fieldBinding'>,
  targetKind: BindingRowKind,
  targetId: string,
  configs: readonly { fieldId: string; numberOnCreate?: boolean; defaultFormula?: unknown }[],
): Promise<void> {
  if (configs.length === 0) return;
  for (const cfg of configs) {
    const existing = await db.fieldBinding.findUnique({
      where: {
        definitionId_targetKind_targetId: {
          definitionId: cfg.fieldId,
          targetKind,
          targetId,
        },
      },
      select: { id: true, numberOnCreate: true, defaultFormula: true },
    });
    if (!existing) {
      await db.fieldBinding.create({
        data: {
          definitionId: cfg.fieldId,
          targetKind,
          targetId,
          numberOnCreate: cfg.numberOnCreate ?? false,
          ...(cfg.defaultFormula !== undefined
            ? { defaultFormula: cfg.defaultFormula as Prisma.InputJsonValue }
            : {}),
        },
      });
      continue;
    }
    const patch: Prisma.FieldBindingUpdateInput = {};
    if (cfg.numberOnCreate && !existing.numberOnCreate) patch.numberOnCreate = true;
    if (cfg.defaultFormula !== undefined && existing.defaultFormula === null) {
      patch.defaultFormula = cfg.defaultFormula as Prisma.InputJsonValue;
    }
    if (Object.keys(patch).length > 0) {
      await db.fieldBinding.update({ where: { id: existing.id }, data: patch });
    }
  }
}
