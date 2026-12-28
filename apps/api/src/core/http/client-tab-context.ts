import { AsyncLocalStorage } from 'node:async_hooks';

/** Имя HTTP-заголовка с уникальным идентификатором вкладки браузера (#1967). */
export const CLIENT_TAB_ID_HEADER = 'x-nodus-tab-id';

/** Служебное поле JSONB-полезной нагрузки события для проброса вкладки-инициатора в WS-конверт (#1967). */
export const ORIGIN_TAB_PAYLOAD_KEY = '_originTabId';

/** Допустимый формат идентификатора вкладки: компактная безопасная строка (UUID / nanoid). */
const CLIENT_TAB_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;

/**
 * Валидирует заголовок `X-Nodus-Tab-Id` от браузера: отбрасывает пустые,
 * слишком длинные и невалидные значения (защита JSONB-событий от мусора).
 */
export function parseClientTabId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return CLIENT_TAB_ID_RE.test(trimmed) ? trimmed : undefined;
}

/**
 * Контекст вкладки-инициатора текущего HTTP-запроса (AsyncLocalStorage, #1967):
 * `ClientTabInterceptor` сохраняет валидированный `X-Nodus-Tab-Id` на время
 * обработки запроса, `EventBus.emit` добавляет его в outbox-событие, а
 * `RedisStreamPublisher` выносит его в верхнеуровневое поле `RealtimeEnvelope.originTabId`.
 * Благодаря этому WS-эхо гасится только в той вкладке, которая сделала мутацию,
 * а вторая вкладка того же пользователя получает живое обновление без F5.
 */
const storage = new AsyncLocalStorage<string>();

export const ClientTabContext = {
  /** Выполняет колбэк в контексте указанного идентификатора вкладки. */
  run<T>(tabId: string, fn: () => T): T {
    return storage.run(tabId, fn);
  },
  /** Возвращает идентификатор вкладки текущего HTTP-запроса (или `undefined` вне HTTP). */
  current(): string | undefined {
    return storage.getStore();
  },
};
