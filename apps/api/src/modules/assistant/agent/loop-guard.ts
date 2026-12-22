import type { LlmMessage } from '../providers/llm-provider.port.js';
import { CLEARED_MARKER } from './context-budget.js';

/**
 * Защита от зацикливания и бесполезных повторов в агентном цикле (#1562).
 *
 * Отслеживает уже выполненные `read`-вызовы по каноническому ключу
 * `(toolId, input)`:
 * - если модель повторяет тот же успешный вызов, а прошлый результат ещё лежит
 *   в контексте (не вычищен `clearOldToolResults`), запрос в API не повторяется —
 *   модель получает подсказку с номером прошлого шага и советом по `cursor` или
 *   сужению фильтров;
 * - если два шага подряд не дают ни одного нового полезного результата (или
 *   модель упорно повторяет заблокированный вызов), цикл переходит в «мягкую
 *   посадку» и формирует итоговый ответ по уже собранным фактам.
 */

/** Причина досрочного или планового завершения сбора данных перед итоговым ответом. */
export type LandingReason = 'max_steps' | 'loop' | 'time_budget';

/** Запись об успешном чтении, чей результат ещё может оставаться в контексте. */
interface RecordedRead {
  step: number;
  callId: string;
  truncated: boolean;
  repeatCount: number;
}

/** Решение по очередному `read`-вызову перед его выполнением. */
export type DuplicateCheckResult =
  | { duplicate: false; key: string }
  | { duplicate: true; key: string; hint: string; repeatCount: number };

/** Маркеры обрезки/неполноты выдачи, при которых модели полезно подсказать про фильтры и cursor. */
const TRUNCATION_MARKERS = [
  '[сокращено',
  '… есть следующая страница',
  '… ещё ',
  'показаны первые',
] as const;

/** Детерминированная сериализация аргументов (независимо от порядка ключей объекта). */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => left.localeCompare(right));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
}

/** Проверяет, содержит ли текст результата инструмента признаки обрезки или пагинации. */
export function isTruncatedResult(text: string): boolean {
  return TRUNCATION_MARKERS.some((marker) => text.includes(marker));
}

/** Проверяет, что прошлый результат инструмента всё ещё доступен модели в `messages`. */
function isResultStillInContext(messages: readonly LlmMessage[], callId: string): boolean {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === 'tool' && message.tool_call_id === callId) {
      return !message.content.includes(CLEARED_MARKER);
    }
  }
  return false;
}

/** Транзиентные коды ошибок, для которых допускается одна повторная попытка. */
const TRANSIENT_ERROR_CODES: ReadonlySet<string> = new Set([
  'ASSISTANT_TOOL_TIMEOUT',
  'HTTP_500',
  'HTTP_502',
  'HTTP_503',
  'HTTP_504',
  'HTTP_429',
]);

/** Трекер прогресса и повторов в пределах одного прогона `AgentRunnerService`. */
export class RunLoopGuard {
  private readonly succeededReads = new Map<string, RecordedRead>();
  private readonly failedCalls = new Map<string, number>();
  private stagnantSteps = 0;

  /** Проверяет, не повторяет ли модель уже выполненное чтение с теми же аргументами. */
  checkDuplicateRead(
    toolId: string,
    input: unknown,
    messages: readonly LlmMessage[],
  ): DuplicateCheckResult {
    const key = `${toolId}:${canonicalJson(input)}`;
    const existing = this.succeededReads.get(key);
    if (!existing) return { duplicate: false, key };

    // Если старый ответ уже очищен сжатием контекста — разрешаем перечитать заново.
    if (!isResultStillInContext(messages, existing.callId)) {
      this.succeededReads.delete(key);
      return { duplicate: false, key };
    }

    existing.repeatCount += 1;
    const hint = existing.truncated
      ? `Повторный вызов ${toolId} с теми же параметрами пропущен: этот ответ уже получен на шаге ${existing.step}. Вывод был ограничен по размеру или разбит на страницы — используй cursor (если он указан в выдаче) либо уточни фильтры (поиск, стадия, проект, диапазон). Повтор с теми же аргументами вернёт тот же срез.`
      : `Повторный вызов ${toolId} с теми же параметрами пропущен: идентичные данные уже получены на шаге ${existing.step} и не изменились. Не повторяй тот же вызов — используй уже прочитанный результат или переходи к ответу.`;

    return {
      duplicate: true,
      key,
      hint,
      repeatCount: existing.repeatCount,
    };
  }

  /** Фиксирует итог выполненного вызова (успех чтения или повторяемую ошибку валидации). */
  recordOutcome(
    toolId: string,
    input: unknown,
    callId: string,
    step: number,
    outcome: { ok: boolean; text: string; errorCode?: string },
  ): { progressed: boolean } {
    const key = `${toolId}:${canonicalJson(input)}`;
    if (outcome.ok) {
      this.succeededReads.set(key, {
        step,
        callId,
        truncated: isTruncatedResult(outcome.text),
        repeatCount: 0,
      });
      return { progressed: true };
    }

    // Учитываем повторы любых кодов ошибок по (toolId, args, errorCode):
    // транзиентные ошибки допускают 1 повтор (seen <= 2), детерминированные — не дают прогресса при повторе (seen === 1).
    const code = outcome.errorCode ?? 'ERROR';
    const errorKey = `${key}:${code}`;
    const seen = (this.failedCalls.get(errorKey) ?? 0) + 1;
    this.failedCalls.set(errorKey, seen);
    if (TRANSIENT_ERROR_CODES.has(code)) {
      return { progressed: seen <= 2 };
    }
    return { progressed: seen === 1 };
  }

  /**
   * Обновляет счётчик шагов без прогресса; возвращает `true`, если пора остановить
   * вызовы инструментов и перейти к финальному ответу.
   */
  recordStep(stats: {
    totalCalls: number;
    progressedCalls: number;
    maxDuplicateRepeat: number;
  }): boolean {
    if (stats.totalCalls === 0) return false;
    if (stats.progressedCalls > 0) {
      this.stagnantSteps = 0;
    } else {
      this.stagnantSteps += 1;
    }
    return this.stagnantSteps >= 2 || stats.maxDuplicateRepeat >= 2;
  }
}
