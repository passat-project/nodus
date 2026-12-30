import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

/** Внутренний заголовок одноразового токена для проброса `AiPrivacyContext` через `fastify.inject`. */
export const AI_PRIVACY_INJECT_HEADER = 'x-nodus-internal-ai-privacy';

/** Контекст приватности ИИ-запроса: передаётся по стеку `fastify.inject` внутри API. */
export interface AiPrivacyState {
  /** Исключать конфиденциальные письма/задачи, их чаты и секретные проекты (ADR-0044/0050). */
  excludeConfidential: boolean;
}

const storage = new AsyncLocalStorage<AiPrivacyState>();

/**
 * Процессный реестр одноразовых токенов `fastify.inject` → `onRequest`.
 * Защищает от потери `AsyncLocalStorage` в ленивом thenable `light-my-request`
 * и исключает подделку заголовка внешним HTTP-клиентом (#2038).
 */
const injectTokens = new Map<string, boolean>();

/**
 * Неподделываемый серверный контекст приватности ИИ-ассистента (ADR-0044/0050).
 *
 * Устанавливается в `ToolExecutorService.inject()` (и восстанавливается в Fastify `onRequest`
 * по одноразовому внутреннему токену), чтобы доменные сервисы фильтрации
 * (`tasks`, `correspondence`, `projects`, `kb`, `chat`, `search`) скрывали конфиденциальные
 * сущности, секретные проекты и ограниченные БЗ при облачном LLM-провайдере.
 * Внешний HTTP-клиент не может подделать или снять этот флаг.
 */
export const AiPrivacyContext = {
  /** Выполняет операцию с заданной политикой исключения конфиденциальных данных. */
  run<T>(excludeConfidential: boolean, fn: () => T): T {
    return storage.run({ excludeConfidential }, fn);
  },

  /** Регистрирует одноразовый внутренний токен для проброса политики через `fastify.inject`. */
  issueInjectToken(excludeConfidential: boolean): string {
    const token = randomUUID();
    injectTokens.set(token, excludeConfidential);
    return token;
  },

  /**
   * Потребляет одноразовый токен из заголовка `onRequest` (возвращает `undefined` для чужих/поддельных значений).
   */
  consumeInjectToken(raw: unknown): boolean | undefined {
    if (typeof raw !== 'string' || raw.length === 0) return undefined;
    const value = injectTokens.get(raw);
    if (value === undefined) return undefined;
    injectTokens.delete(raw);
    return value;
  },

  /** Отзывает неиспользованный токен в `finally` (если запрос оборвался до `onRequest`). */
  revokeInjectToken(token: string): void {
    injectTokens.delete(token);
  },

  /** Возвращает `true`, если текущий вызов идёт от облачного ИИ-ассистента и требует скрывать закрытые данные. */
  shouldExcludeConfidential(): boolean {
    return storage.getStore()?.excludeConfidential === true;
  },
};
