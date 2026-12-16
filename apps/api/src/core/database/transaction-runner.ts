import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable, Logger } from '@nestjs/common';

import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from './prisma.service.js';

/** Хранилище post-commit колбэков текущей интерактивной транзакции (#1616). */
const postCommitHooks = new AsyncLocalStorage<Array<() => void>>();

/**
 * Регистрирует синхронный побочный эффект (например, сброс in-memory кэша), который
 * выполнится строго ПОСЛЕ успешного `COMMIT` текущей транзакции `TransactionRunner.run`.
 * При откате/ретрае колбэки не вызываются; вне транзакции выполняется немедленно.
 */
export function runAfterCommit(fn: () => void): void {
  const hooks = postCommitHooks.getStore();
  if (hooks) {
    hooks.push(fn);
  } else {
    fn();
  }
}

/** Коды PostgreSQL (сериализация и deadlock), на которых транзакцию безопасно повторить. */
const RETRYABLE_PG_CODES = new Set(['40001', '40P01']);

/** Базовая задержка (мс) перед повтором deadlock-транзакции вне тестовой среды. */
const DEFAULT_RETRY_BASE_DELAY_MS = 15;

/** Максимальный случайный разброс (мс) поверх базовой задержки: итого 15..45 мс. */
const RETRY_JITTER_SPAN_MS = 31;

/** Транзакционный клиент, пробрасываемый в репозитории и EventBus. */
export type TransactionClient = Prisma.TransactionClient;

/**
 * Канон транзакций (patterns.md): сервис вызывает
 * `this.txRunner.run(async (tx) => …)`, tx передаётся в репозиторий
 * и `eventBus.emit(tx, …)`.
 */
@Injectable()
export class TransactionRunner {
  private readonly logger = new Logger(TransactionRunner.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Выполняет fn в интерактивной транзакции с таймаутом (защита от зависших tx) и прогоняет post-commit хуки. */
  async run<T>(fn: (tx: TransactionClient) => Promise<T>): Promise<T> {
    const hooks: Array<() => void> = [];
    const result = await postCommitHooks.run(hooks, () =>
      this.prisma.$transaction(fn, { timeout: 10_000 }),
    );
    for (const hook of hooks) {
      try {
        hook();
      } catch (error) {
        // Транзакция уже закоммичена — изолируем падение post-commit хука, не ломая ответ и остальные хуки (#1616).
        this.logger.error(
          'Post-commit hook failed',
          error instanceof Error ? error.stack : String(error),
        );
      }
    }
    return result;
  }

  /**
   * Транзакция с повтором на deadlock/конфликт сериализации (#1109).
   * Взаимные циклы шагов кнопок (`for_each`) берут локи в разном порядке,
   * и PostgreSQL может выбрать жертву `40P01`; первая попытка откатывается
   * целиком, повтор безопасен. Поддерживаются ошибки Prisma (`P2034`/`40001`),
   * raw SQL (`meta.code`) и Prisma 7 + `@prisma/adapter-pg` (`meta.driverAdapterError.cause`).
   */
  async runRetryable<T>(
    fn: (tx: TransactionClient) => Promise<T>,
    options: { attempts?: number; baseDelayMs?: number } = {},
  ): Promise<T> {
    const rawAttempts = options.attempts ?? 2;
    const attempts = Number.isFinite(rawAttempts) ? Math.max(1, Math.trunc(rawAttempts)) : 1;
    const defaultDelay = process.env.NODE_ENV === 'test' ? 0 : DEFAULT_RETRY_BASE_DELAY_MS;
    const rawDelay = options.baseDelayMs ?? defaultDelay;
    const baseDelayMs = Number.isFinite(rawDelay) ? Math.max(0, rawDelay) : 0;
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.run(fn);
      } catch (error) {
        if (attempt >= attempts || !isRetryableTransactionError(error)) throw error;
        // Короткий jitter разводит конкурирующие транзакции, снижая риск повторного deadlock.
        const delayMs =
          baseDelayMs > 0 ? baseDelayMs + Math.floor(Math.random() * RETRY_JITTER_SPAN_MS) : 0;
        this.logger.warn(
          `Retryable transaction conflict (attempt ${attempt}/${attempts}, delay ${delayMs}ms)`,
        );
        if (delayMs > 0) {
          await new Promise<void>((resolve) => {
            setTimeout(resolve, delayMs);
          });
        }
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

/** Deadlock/serialization-ошибки PostgreSQL (включая Prisma 7 + `@prisma/adapter-pg`), на которых транзакцию можно повторить. */
export function isRetryableTransactionError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as {
    code?: unknown;
    meta?: {
      code?: unknown;
      driverAdapterError?: {
        cause?: {
          kind?: unknown;
          originalCode?: unknown;
        };
      };
    };
  };
  const driverCause = candidate.meta?.driverAdapterError?.cause;
  if (driverCause?.kind === 'TransactionWriteConflict') return true;
  const codes = [candidate.code, candidate.meta?.code, driverCause?.originalCode];
  return codes.some(
    (code) => code === 'P2034' || (typeof code === 'string' && RETRYABLE_PG_CODES.has(code)),
  );
}
