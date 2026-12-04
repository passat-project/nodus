import type { TransactionClient } from './transaction-runner.js';

/**
 * Выполняет операцию внутри PostgreSQL `SAVEPOINT` текущей транзакции (DATA-16).
 * При сбое БД откатывает только вложенную точку сохранения (`ROLLBACK TO SAVEPOINT`),
 * не переводя внешнюю транзакцию в аварийное состояние `25P02`, и пробрасывает ошибку
 * вызывающему для штатного `catch`. В unit-тестах с простым моком `tx` без
 * `$executeRawUnsafe` выполняется напрямую.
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
    throw error;
  }
}
