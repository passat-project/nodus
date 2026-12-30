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

/** Запись одноразового токена с меткой истечения (защита от утечки памяти в долгоживущем процессе). */
interface InjectTokenEntry {
  excludeConfidential: boolean;
  expiresAt: number;
}

/** Максимальный срок жизни неиспользованного одноразового токена `fastify.inject` (60 с). */
const INJECT_TOKEN_TTL_MS = 60_000;

/** Потолок числа одновременно активных токенов `fastify.inject` (вытеснение старейших при переполнении). */
const INJECT_TOKENS_MAX_SIZE = 10_000;

/**
 * Процессный реестр одноразовых токенов `fastify.inject` → `onRequest`.
 * Защищает от потери `AsyncLocalStorage` в ленивом thenable `light-my-request`
 * и исключает подделку заголовка внешним HTTP-клиентом (#2038).
 */
const injectTokens = new Map<string, InjectTokenEntry>();

/** Лениво удаляет просроченные токены и удерживает размер реестра ниже `INJECT_TOKENS_MAX_SIZE`. */
function pruneInjectTokens(now: number): void {
  for (const [key, entry] of injectTokens) {
    if (entry.expiresAt <= now) {
      injectTokens.delete(key);
    } else if (injectTokens.size < INJECT_TOKENS_MAX_SIZE) {
      // Порядок вставки в Map монотонен по expiresAt — далее записи ещё свежие.
      break;
    } else {
      injectTokens.delete(key);
    }
  }
}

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
    const now = Date.now();
    if (injectTokens.size > 0) pruneInjectTokens(now);
    const token = randomUUID();
    injectTokens.set(token, { excludeConfidential, expiresAt: now + INJECT_TOKEN_TTL_MS });
    return token;
  },

  /**
   * Потребляет одноразовый токен из заголовка `onRequest` (возвращает `undefined` для чужих/просроченных значений).
   */
  consumeInjectToken(raw: unknown): boolean | undefined {
    if (typeof raw !== 'string' || raw.length === 0) return undefined;
    const entry = injectTokens.get(raw);
    if (entry === undefined) return undefined;
    injectTokens.delete(raw);
    if (entry.expiresAt <= Date.now()) return undefined;
    return entry.excludeConfidential;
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
