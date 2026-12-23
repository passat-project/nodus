import type { TransactionClient } from './transaction-runner.js';

/**
 * Транзиентные и инфраструктурные SQLSTATE PostgreSQL / Prisma, которые НЕЛЬЗЯ глотать
 * внутри локального `catch` SAVEPOINT — транзакцию нужно прервать и отдать в ретрай BullMQ / EventDispatcher.
 */
const TRANSIENT_PG_CODES = new Set([
  '40P01',
  '55P03',
  '40001',
  '25P02',
  'P2034',
  'P2028',
  'P2024',
  'P1001',
  'P1008',
  'P1017',
  '08000',
  '08003',
  '08006',
  '57014',
  '57P01',
  '57P02',
  '57P03',
]);

/** Проверяет, является ли ошибка транзиентным сбоем блокировки, таймаута или соединения PG/Prisma. */
export function isTransientPgError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as {
    code?: unknown;
    meta?: {
      code?: unknown;
      driverAdapterError?: { cause?: { kind?: unknown; code?: unknown; originalCode?: unknown } };
    };
    driverAdapterError?: { cause?: { kind?: unknown; code?: unknown; originalCode?: unknown } };
    cause?: { kind?: unknown; code?: unknown; originalCode?: unknown };
  };
  const kinds = [
    err.meta?.driverAdapterError?.cause?.kind,
    err.driverAdapterError?.cause?.kind,
    err.cause?.kind,
  ];
  if (kinds.includes('TransactionWriteConflict')) return true;
  const candidates = [
    err.code,
    err.meta?.code,
    err.meta?.driverAdapterError?.cause?.code,
    err.meta?.driverAdapterError?.cause?.originalCode,
    err.driverAdapterError?.cause?.code,
    err.driverAdapterError?.cause?.originalCode,
    err.cause?.code,
    err.cause?.originalCode,
  ];
  return candidates.some((code) => typeof code === 'string' && TRANSIENT_PG_CODES.has(code));
}

/**
 * Выполняет операцию внутри PostgreSQL `SAVEPOINT` текущей транзакции (DATA-16).
 * При сбое БД откатывает и освобождает вложенную точку сохранения (`ROLLBACK TO SAVEPOINT` +
 * `RELEASE SAVEPOINT`), не переводя внешнюю транзакцию в аварийное состояние `25P02`, и
 * пробрасывает ошибку вызывающему для штатного `catch`. В unit-тестах с простым моком `tx`
 * без `$executeRawUnsafe` выполняется напрямую.
 */
export async function withSavepoint<T>(
  tx: TransactionClient,
  name: string,
  fn: () => Promise<T>,
): Promise<T> {
  const safeName = name.replace(/[^a-zA-Z0-9_]/g, '_');
  const raw = (tx as unknown as { $executeRawUnsafe?: (sql: string) => Promise<unknown> })
    .$executeRawUnsafe;
  if (typeof raw !== 'function') {
    return fn();
  }
  await raw.call(tx, `SAVEPOINT ${safeName}`);
  try {
    const result = await fn();
    await raw.call(tx, `RELEASE SAVEPOINT ${safeName}`);
    return result;
  } catch (error) {
    await raw.call(tx, `ROLLBACK TO SAVEPOINT ${safeName}`).catch(() => undefined);
    await raw.call(tx, `RELEASE SAVEPOINT ${safeName}`).catch(() => undefined);
    throw error;
  }
}
