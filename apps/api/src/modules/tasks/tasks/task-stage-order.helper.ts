import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { safeKeyBetween } from '../../../core/lib/fractional-index.js';

/**
 * Вычисляет безопасный ключ порядка `stageOrder` для позиции `index` в стадии
 * (без самой задачи, #1448):
 * - фильтрует мягко удалённые задачи (`deletedAt: null`);
 * - перешагивает унаследованные или конкурентные дубли ключей (сортировка
 *   детерминирована парой `(stageOrder, id)`, без блокировки всей стадии);
 * - защищён от ключей с хвостовым `'0'` через `safeKeyBetween`.
 */
export async function computeStageKeyAt(
  tx: TransactionClient,
  stageId: string,
  index: number | undefined,
  exceptId?: string,
): Promise<string> {
  const where = {
    stageId,
    deletedAt: null,
    ...(exceptId ? { id: { not: exceptId } } : {}),
  };
  if (index === undefined || index === 0) {
    const first = await tx.task.findFirst({
      where,
      orderBy: [{ stageOrder: 'asc' }, { id: 'asc' }],
      select: { stageOrder: true },
    });
    return safeKeyBetween(null, first?.stageOrder ?? null);
  }
  const near = await tx.task.findMany({
    where,
    orderBy: [{ stageOrder: 'asc' }, { id: 'asc' }],
    skip: index - 1,
    take: 2,
    select: { stageOrder: true },
  });
  const before = near[0]?.stageOrder ?? null;
  let after = near[1]?.stageOrder ?? null;
  if (before !== null && after !== null && before >= after) {
    const next = await tx.task.findFirst({
      where: { ...where, stageOrder: { gt: before } },
      orderBy: [{ stageOrder: 'asc' }, { id: 'asc' }],
      select: { stageOrder: true },
    });
    after = next?.stageOrder ?? null;
  }
  return safeKeyBetween(before, after);
}
