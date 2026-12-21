import type {
  TransactionClient,
  TransactionRunner,
} from '../../core/database/transaction-runner.js';
import type { FileStorage } from '../../core/ports/file-storage.port.js';

/**
 * Выполняет доменную мутацию БЗ (удаление страницы или отвязку файла) атомарно
 * с переносом осиротевших файлов в 30-дневную корзину `FILE_STORAGE.trash` (#1709).
 *
 * `beforeMutate` выполняется строго под `file_objects FOR UPDATE` и возвращает
 * подмножество действительно осиротевших `lockedIds`:
 * - если файл ещё привязан к другой странице (`[]`), доменная отвязка коммитится
 *   без `UPDATE file_objects` и БЕЗ отката с потерей row lock (исключает write skew
 *   при параллельном удалении последних двух привязок);
 * - при отсутствии `storage.trash` (в изолированных unit-моках) используется
 *   прямое `storage.remove` без проглатывания ошибки.
 */
export async function runWithKbFileTrash<T>(
  deps: {
    txRunner: TransactionRunner;
    storage: FileStorage;
  },
  opts: {
    candidateFileIds: readonly string[];
    actorId: string;
    mutate: (tx: TransactionClient) => Promise<{ result: T; orphanedFileIds: string[] }>;
  },
): Promise<T> {
  const uniqueCandidates = [...new Set(opts.candidateFileIds)];
  if (!deps.storage.trash) {
    const { result, orphanedFileIds } = await deps.txRunner.run((tx) => opts.mutate(tx));
    if (orphanedFileIds.length > 0) {
      await deps.storage.remove(orphanedFileIds);
    }
    return result;
  }

  if (uniqueCandidates.length > 0) {
    let mutated = false;
    let outcome: T | undefined;
    let extraOrphans: string[] = [];

    await deps.storage.trash(uniqueCandidates, {
      deletedBy: opts.actorId,
      reason: 'attachment_detached',
      beforeMutate: async (tx, lockedIds) => {
        const { result, orphanedFileIds } = await opts.mutate(tx);
        const lockedSet = new Set(lockedIds);
        const toTrash = orphanedFileIds.filter((id) => lockedSet.has(id));
        extraOrphans = orphanedFileIds.filter((id) => !lockedSet.has(id));
        outcome = result;
        mutated = true;
        return toTrash;
      },
    });

    if (mutated) {
      if (extraOrphans.length > 0) {
        await deps.storage.trash(extraOrphans, {
          deletedBy: opts.actorId,
          reason: 'attachment_detached',
        });
      }
      return outcome as T;
    }
  }

  // Кандидатов нет либо все они уже удалены/в корзине в `file_objects` (`locked.length === 0`).
  const missingCandidates = new Set(uniqueCandidates);
  const { result, orphanedFileIds } = await deps.txRunner.run((tx) => opts.mutate(tx));
  const newlyDiscovered = orphanedFileIds.filter((id) => !missingCandidates.has(id));
  if (newlyDiscovered.length > 0) {
    await deps.storage.trash(newlyDiscovered, {
      deletedBy: opts.actorId,
      reason: 'attachment_detached',
    });
  }
  return result;
}
