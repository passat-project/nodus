import { ASSISTANT_LIMITS } from '@nodus/contracts';

import type { LlmMessage } from '../providers/llm-provider.port.js';
import { asToolData } from '../tools/tool-data.js';

/**
 * Бюджет контекста прогона (#1489, заменяет #943):
 * - динамический порог `min(100k, window - reserve)` по окну выбранной модели;
 * - бюджет свежего дословного хвоста рядом с саммари;
 * - аварийная пачечная очистка старых tool_result только у края окна.
 */

/** Оценка токенов по символам: для русского текста ~3 знака на токен. */
export function estimateTokens(text: string): number {
  return text.length === 0 ? 0 : Math.ceil(text.length / 3);
}

/** Реальное окно модели: contextWindow модели → env → консервативный дефолт. */
export function resolveContextWindow(
  modelContextWindow?: number | null,
  env: NodeJS.ProcessEnv = process.env,
): number {
  if (
    typeof modelContextWindow === 'number' &&
    Number.isFinite(modelContextWindow) &&
    modelContextWindow >= 8_000 &&
    modelContextWindow <= 10_000_000
  ) {
    return Math.floor(modelContextWindow);
  }
  const raw = Number(env.ASSISTANT_CONTEXT_WINDOW_TOKENS);
  if (Number.isFinite(raw) && raw >= 8_000 && raw <= 10_000_000) return Math.floor(raw);
  return ASSISTANT_LIMITS.contextWindowTokens;
}

/** Резерв под последний ответ/суммаризацию: 24k, но не более 25% малого окна. */
export function contextReserveTokens(windowTokens: number): number {
  return Math.min(ASSISTANT_LIMITS.contextReserveTokens, Math.floor(windowTokens * 0.25));
}

/** Порог автосжатия: не выше 100k и не выше безопасного остатка окна. */
export function compactionThresholdTokens(windowTokens: number): number {
  const reserve = contextReserveTokens(windowTokens);
  const safeCap = Math.max(8_000, windowTokens - reserve);
  return Math.min(ASSISTANT_LIMITS.contextCompactTargetTokens, safeCap);
}

/** Бюджет дословного хвоста: 12k, но не более 20% порога (защита от зацикливания). */
export function keepTailBudget(thresholdTokens: number): number {
  return Math.min(ASSISTANT_LIMITS.contextKeepTailTokens, Math.floor(thresholdTokens * 0.2));
}

/** Заполнение контекста дошло до порога сжатия для окна выбранной модели. */
export function shouldCompact(
  contextTokens: number | null | undefined,
  modelContextWindow?: number | null,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!contextTokens || contextTokens <= 0) return false;
  const windowTokens = resolveContextWindow(modelContextWindow, env);
  return contextTokens >= compactionThresholdTokens(windowTokens);
}

/** Оценка контекста, когда провайдер не прислал usage (сеть/локальная модель). */
export function estimateMessagesTokens(messages: readonly LlmMessage[]): number {
  return messages.reduce((sum, message) => {
    if (message.role === 'tool') return sum + estimateTokens(message.content);
    const content = message.content ?? '';
    let callsTokens = 0;
    if (message.role === 'assistant' && message.tool_calls) {
      for (const call of message.tool_calls) {
        callsTokens +=
          20 + estimateTokens(call.function.name) + estimateTokens(call.function.arguments);
      }
    }
    return sum + estimateTokens(content) + callsTokens;
  }, 0);
}

/** Аварийный предохранитель внутри прогона: близко к жёсткому лимиту окна. */
export function emergencyClearThresholdTokens(windowTokens: number): number {
  const reserve = contextReserveTokens(windowTokens);
  return windowTokens - Math.floor(reserve * 0.6);
}

/** Маркер зачищенного старого результата инструмента в контексте прогона. */
export const CLEARED_MARKER = 'Результат очищен для экономии контекста';

/**
 * Аварийная очистка старых tool_result (#1489): в обычном многошаговом прогоне
 * историю НЕ мутируем (иначе ломается KV-cache между шагами). Вызывается только
 * у края окна и чистит сразу пачкой, оставляя последние `keep` результатов.
 * При `includeToolSearch: true` (второй аварийный проход) очищает и старые `tools.search`.
 */
export function clearOldToolResults(
  messages: LlmMessage[],
  keep: number = ASSISTANT_LIMITS.toolResultEmergencyKeep,
  options?: { includeToolSearch?: boolean },
): number {
  const toolIndexes = messages.flatMap((message, index) =>
    message.role === 'tool' ? [index] : [],
  );
  if (toolIndexes.length <= keep) return 0;

  const callNames = new Map<string, string>();
  for (const message of messages) {
    if (message.role === 'assistant' && message.tool_calls) {
      for (const call of message.tool_calls) callNames.set(call.id, call.function.name);
    }
  }

  const includeToolSearch = options?.includeToolSearch === true;
  const keepSet = new Set(toolIndexes.slice(-keep));
  let cleared = 0;
  for (const index of toolIndexes) {
    if (keepSet.has(index)) continue;
    const message = messages[index];
    if (!message || message.role !== 'tool') continue;
    if (message.content.includes(CLEARED_MARKER)) continue;
    const toolName = callNames.get(message.tool_call_id) ?? 'tool';
    if (!includeToolSearch && toolName === 'tools.search') continue;
    message.content = asToolData(toolName, `${CLEARED_MARKER} (старый шаг прогона).`);
    cleared += 1;
  }
  return cleared;
}
