import type { Logger } from '@nestjs/common';
import type { CustomFieldValue } from '@nodus/contracts';

import { isTransientPgError, withSavepoint } from '../../../core/database/savepoint.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { LetterFieldsWriter } from './letter-fields.writer.js';

/** Записывает изменившиеся формулы письма одним батчем (с поштучным fallback под SAVEPOINT). */
export async function applyLetterFormulaBatch(
  fields: LetterFieldsWriter,
  log: Logger,
  tx: TransactionClient,
  letterId: string,
  actorId: string | null,
  patch: Record<string, CustomFieldValue | null>,
  changedCells: readonly { fieldId: string; value: CustomFieldValue | null }[],
): Promise<Set<string>> {
  const failed = new Set<string>();
  if (changedCells.length === 0) return failed;
  try {
    await withSavepoint(tx, `lf_b_${letterId.slice(0, 8)}`, () =>
      fields.applyFormulaValues(tx, { letterId, values: patch, actorId }),
    );
    return failed;
  } catch (error) {
    if (isTransientPgError(error)) throw error;
    if (changedCells.length === 1) {
      failed.add(changedCells[0]!.fieldId);
      log.warn(
        `Формула письма ${letterId}/${changedCells[0]!.fieldId} не записана: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return failed;
    }
  }
  for (const item of changedCells) {
    try {
      await withSavepoint(tx, `lf_${item.fieldId.slice(0, 8)}`, () =>
        fields.applyFormulaValues(tx, {
          letterId,
          values: { [item.fieldId]: item.value },
          actorId,
        }),
      );
    } catch (error) {
      if (isTransientPgError(error)) throw error;
      failed.add(item.fieldId);
      log.warn(
        `Формула письма ${letterId}/${item.fieldId} не записана: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
  return failed;
}
