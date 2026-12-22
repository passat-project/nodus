import { AsyncLocalStorage } from 'node:async_hooks';

/** Контекст приватности ИИ-запроса: передаётся по стеку `fastify.inject` внутри API. */
export interface AiPrivacyState {
  /** Исключать конфиденциальные письма/задачи, их чаты и секретные проекты (ADR-0044/0050). */
  excludeConfidential: boolean;
}

const storage = new AsyncLocalStorage<AiPrivacyState>();

/**
 * Неподделываемый серверный контекст приватности ИИ-ассистента (ADR-0044/0050).
 *
 * Устанавливается в `ToolExecutorService.inject()` вокруг внутреннего вызова `fastify.inject`,
 * чтобы доменные сервисы фильтрации (`tasks`, `correspondence`, `projects`, `kb`, `chat`, `search`)
 * скрывали конфиденциальные сущности и секретные проекты при облачном LLM-провайдере.
 * Внешний HTTP-клиент не может подделать или снять этот флаг.
 */
export const AiPrivacyContext = {
  /** Выполняет операцию с заданной политикой исключения конфиденциальных данных. */
  run<T>(excludeConfidential: boolean, fn: () => T): T {
    return storage.run({ excludeConfidential }, fn);
  },

  /** Возвращает `true`, если текущий вызов идёт от облачного ИИ-ассистента и требует скрывать закрытые данные. */
  shouldExcludeConfidential(): boolean {
    return storage.getStore()?.excludeConfidential === true;
  },
};
