import { Injectable } from '@nestjs/common';

import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from './prisma.service.js';

/** Транзакционный клиент, пробрасываемый в репозитории и EventBus. */
export type TransactionClient = Prisma.TransactionClient;

/**
 * Канон транзакций (patterns.md): сервис вызывает
 * `this.txRunner.run(async (tx) => …)`, tx передаётся в репозиторий
 * и `eventBus.emit(tx, …)`.
 */
@Injectable()
export class TransactionRunner {
  constructor(private readonly prisma: PrismaService) {}

  /** Выполняет fn в интерактивной транзакции с таймаутом (защита от зависших tx). */
  run<T>(fn: (tx: TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(fn, { timeout: 10_000 });
  }

  /**
   * Транзакция с одним повтором на deadlock/конфликт сериализации (#1109).
   * Взаимные циклы шагов кнопок (`for_each`) берут локи в разном порядке,
   * и PostgreSQL может выбрать жертву `40P01`; первая попытка откатывается
   * целиком, повтор безопасен. Prisma отдаёт это как `P2034`/`40001`, raw
   * SQL — кодом `40P01` в `meta.code`; тексты ошибок намеренно не матчим.
   */
  async runRetryable<T>(
    fn: (tx: TransactionClient) => Promise<T>,
    options: { attempts?: number } = {},
  ): Promise<T> {
    const attempts = Math.max(1, options.attempts ?? 2);
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.run(fn);
      } catch (error) {
        if (attempt >= attempts || !isRetryableTransactionError(error)) throw error;
        // Повтор сразу: транзакция уже откатилась, соединение свободно.
      }
    }
  }

  /**
   * Выполняет read-only операцию напрямую на пуле без открытия интерактивной транзакции
   * (не удерживает соединение БД между шагами, PERF-01).
   */
  read<T>(fn: (db: TransactionClient) => Promise<T>): Promise<T> {
    return fn(this.prisma);
  }
}

/** Deadlock/serialization-ошибки PostgreSQL, на которых транзакцию можно повторить. */
function isRetryableTransactionError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; meta?: { code?: unknown } };
  const codes = [candidate.code, candidate.meta?.code];
  return codes.some((code) => code === 'P2034' || code === '40001' || code === '40P01');
}
