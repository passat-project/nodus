import { DIRECTORY_EVENTS, type DomainEventHandler } from '@nodus/contracts';

/** Размер батча, период опроса и потолок drain-батчей за один проход outbox (#1278). */
export const DISPATCHER_BATCH_SIZE = 100;
export const DISPATCHER_POLL_INTERVAL_MS = 250;
export const DISPATCHER_MAX_DRAIN_BATCHES = 20;

/**
 * Параметры бэкоффа упорно падающего события: первые попытки без паузы
 * (транзиентный сбой), затем экспонента до потолка; после `POISON_ATTEMPTS`
 * упавший обработчик снимается с повторов (AUD-012, #267).
 */
export const DISPATCHER_FREE_RETRIES = 2;
export const DISPATCHER_BACKOFF_BASE_MS = 2_000;
export const DISPATCHER_BACKOFF_MAX_MS = 5 * 60_000;
export const DISPATCHER_POISON_ATTEMPTS = 8;

/**
 * События отзыва доступа: упавший обработчик НЕ снимается с повторов после
 * `POISON_ATTEMPTS` — отзыв прав не теряется молча (#866).
 */
export const ACCESS_REVOCATION_EVENTS: ReadonlySet<string> = new Set([
  DIRECTORY_EVENTS.USER_DEACTIVATED,
  DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED,
  DIRECTORY_EVENTS.USER_UPDATED,
  DIRECTORY_EVENTS.USER_PASSWORD_RESET_ISSUED,
  DIRECTORY_EVENTS.USER_PASSWORD_CHANGED,
  DIRECTORY_EVENTS.USER_SESSIONS_REVOKED,
]);

/** Тип NestJS-обработчика доменного события с декларативной подпиской `eventType`/`eventTypes`. */
export type DispatcherHandlerInstance = DomainEventHandler & {
  constructor: {
    eventType?: string;
    eventTypes?: readonly string[];
    name: string;
  };
};

/** Состояние экспоненциального бэкоффа для падающего события. */
export interface DispatcherRetryState {
  attempts: number;
  retryAt: number;
  /** Счётчик попыток на каждый обработчик события (DATA-10: сбой соседа не хоронит новый обработчик). */
  handlerAttempts: Map<string, number>;
}

/** Вычисляет задержку следующего повтора события с экспоненциальным бэкоффом. */
export function computeDispatcherRetryDelayMs(attempts: number): number {
  return attempts <= DISPATCHER_FREE_RETRIES
    ? 0
    : Math.min(
        DISPATCHER_BACKOFF_BASE_MS * 2 ** (attempts - DISPATCHER_FREE_RETRIES - 1),
        DISPATCHER_BACKOFF_MAX_MS,
      );
}

/** Проверяет флаг `retryForever: true` на ошибке обработчика (например, недоступность Redis, #1108). */
export function isRetryForeverError(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    (error as { retryForever?: unknown }).retryForever === true
  );
}

/** Проверяет код Prisma `P2003` (FK-ошибка при конкурентном удалении строки события). */
export function isPrismaFkError(error: unknown): boolean {
  return (
    error !== null && typeof error === 'object' && (error as { code?: unknown }).code === 'P2003'
  );
}
