import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Контекст режима безопасности текущего HTTP-запроса (#2018).
 * Создаётся ЧИСТЫМ объектом-слотом на каждый запрос через `RequestSecurityContext.run(...)`
 * в Fastify `onRequest` hook (`registerCoreFastifyPlugins`), и заполняется после
 * верификации JWT в `JwtAuthGuard` (без `enterWith()` — исключает утечку контекста
 * между параллельными запросами).
 */
export interface RequestSecuritySlot {
  /** Идентификатор аутентифицированного пользователя запроса (`null` до проверки JWT). */
  userId: string | null;
  /** Идентификатор текущей сессии из `payload.sid` (`null` до проверки JWT). */
  sessionId: string | null;
  /** Активен ли «Режим администратора» для данного HTTP-запроса. */
  adminMode: boolean;
  /** Активен ли серверный надзор (`ADMIN_SUPERVISION_EMAILS`) в рамках режима админа. */
  supervision: boolean;
  /** Момент окончания режима администратора (`null`, если режим не активен). */
  adminModeUntil: Date | null;
  /** IP-адрес клиента исходного HTTP-запроса (для `fastify.inject` без подмены на `127.0.0.1`). */
  clientIp?: string | null;
}

const storage = new AsyncLocalStorage<RequestSecuritySlot>();

/** Создаёт пустой слот безопасности для нового HTTP-запроса (с опциональным IP клиента). */
export function createEmptySecuritySlot(clientIp: string | null = null): RequestSecuritySlot {
  return {
    userId: null,
    sessionId: null,
    adminMode: false,
    supervision: false,
    adminModeUntil: null,
    clientIp,
  };
}

/**
 * Реестр контекста безопасности текущего HTTP-запроса на базе `AsyncLocalStorage.run`.
 * Вне HTTP-запроса (BullMQ-воркеры, outbox, бутстрап) `current()` возвращает `undefined`.
 */
export const RequestSecurityContext = {
  /** Выполняет `fn` внутри изолированного слота безопасности (без `enterWith`). */
  run<T>(slot: RequestSecuritySlot, fn: () => T): T {
    return storage.run(slot, fn);
  },

  /** Возвращает текущий слот безопасности HTTP-запроса или `undefined` вне HTTP. */
  current(): RequestSecuritySlot | undefined {
    return storage.getStore();
  },

  /** Заполняет текущий слот после успешной проверки JWT в `JwtAuthGuard`. */
  populate(values: Partial<RequestSecuritySlot>): void {
    const slot = storage.getStore();
    if (!slot) return;
    if (values.userId !== undefined) slot.userId = values.userId;
    if (values.sessionId !== undefined) slot.sessionId = values.sessionId;
    if (values.adminMode !== undefined) slot.adminMode = values.adminMode;
    if (values.supervision !== undefined) slot.supervision = values.supervision;
    if (values.adminModeUntil !== undefined) slot.adminModeUntil = values.adminModeUntil;
  },
};
