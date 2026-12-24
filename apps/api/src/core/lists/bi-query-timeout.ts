import { ErrorCode } from '@nodus/contracts';

import type { PrismaService } from '../database/prisma.service.js';
import type { TransactionClient } from '../database/transaction-runner.js';
import { DomainException } from '../errors/domain-exception.js';

/** Таймаут SQL-запроса BI-конструктора (мс): защищает БД от тяжёлых агрегатов. */
export const BI_QUERY_TIMEOUT_MS = 5000;

/** Выполняет BI-запрос внутри транзакции с жёстким `SET LOCAL statement_timeout = '5000'`. */
export async function runWithBiTimeout<T>(
  prisma: PrismaService,
  fn: (tx: TransactionClient) => Promise<T>,
): Promise<T> {
  try {
    return await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '${BI_QUERY_TIMEOUT_MS}'`);
        return fn(tx);
      },
      // Интерактивный таймаут Prisma выше PG `statement_timeout`, чтобы PG 57014 всегда срабатывал первым.
      { timeout: BI_QUERY_TIMEOUT_MS + 2000 },
    );
  } catch (error) {
    if (isPgTimeoutError(error)) {
      throw new DomainException(
        ErrorCode.REPORT_QUERY_TIMEOUT,
        'Превышено время выполнения запроса отчёта (5 сек)',
        undefined,
        504,
      );
    }
    throw error;
  }
}

/** Распознаёт превышение `statement_timeout` PostgreSQL (`57014`, вкл. Prisma `P2028` и driverAdapterError). */
export function isPgTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as {
    code?: unknown;
    meta?: {
      code?: unknown;
      message?: unknown;
      driverAdapterError?: { cause?: { originalCode?: unknown } };
    };
    driverAdapterError?: { cause?: { originalCode?: unknown } };
    cause?: { originalCode?: unknown; code?: unknown };
    message?: unknown;
  };
  if (
    e.code === '57014' ||
    e.code === 'P2028' ||
    e.meta?.code === '57014' ||
    e.meta?.driverAdapterError?.cause?.originalCode === '57014' ||
    e.driverAdapterError?.cause?.originalCode === '57014' ||
    e.cause?.originalCode === '57014' ||
    e.cause?.code === '57014'
  ) {
    return true;
  }
  const msg = String(e.meta?.message ?? e.message ?? '');
  return msg.includes('57014') || msg.toLowerCase().includes('statement timeout');
}
