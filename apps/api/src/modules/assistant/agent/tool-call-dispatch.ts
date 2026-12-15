import type { LlmToolCall } from '../providers/llm-provider.port.js';
import { normalizeCallToolArgs } from '../tools/tool-args-coercion.js';
import type { AssistantToolDefinition } from '../tools/tool-definition.js';
import { compactToolJsonSchema } from '../tools/tool-embedding-text.js';
import { parseArgs } from './agent-runner.utils.js';
import { CALL_TOOL_ID, SEARCH_TOOL_ID } from './run-routing.js';

/** Максимальное число проблем zod, возвращаемых модели при ошибке аргументов `tools.call`. */
const MAX_VALIDATION_ISSUES = 5;
/** Максимальная длина `toolId` в `tools.call` (согласовано с `system.tools.ts`, защита БД и SSE). */
const MAX_TOOL_ID_LENGTH = 120;

/** Результат разбора и маршрутизации одного вызова инструмента моделью (#1386). */
export type DispatchedToolCall =
  | {
      kind: 'read';
      targetToolId: string;
      tool: AssistantToolDefinition;
      input: unknown;
    }
  | {
      kind: 'write';
      targetToolId: string;
      tool: AssistantToolDefinition;
      input: unknown;
    }
  | {
      kind: 'error';
      targetToolId: string;
      errorCode: string;
      message: string;
      rawInput: unknown;
    };

/** Проверяет, что значение — обычный JSON-объект (не null и не массив). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Гарантирует безопасный объект `Record<string, unknown>` для БД `assistant_tool_calls.args` и SSE `tool.started`. */
function toSafeRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

/** Нормализует и валидирует входные аргументы целевого инструмента с подсказкой схемы при ошибке. */
function validateDispatchedToolInput(
  targetTool: AssistantToolDefinition,
  rawInput: unknown,
): DispatchedToolCall {
  const normalized = normalizeCallToolArgs(rawInput, targetTool);
  if (!normalized.ok) {
    const schemaJson = JSON.stringify(compactToolJsonSchema(targetTool));
    return {
      kind: 'error',
      targetToolId: targetTool.id,
      errorCode: 'VALIDATION_FAILED',
      message: `${normalized.message}. Схема arguments для ${targetTool.id}: ${schemaJson}`,
      rawInput: toSafeRecord(rawInput),
    };
  }

  const validated = targetTool.input.safeParse(normalized.args);
  if (!validated.success) {
    const details = validated.error.issues
      .slice(0, MAX_VALIDATION_ISSUES)
      .map((issue) => `${issue.path.join('.') || 'arguments'}: ${issue.message}`)
      .join('; ');
    const schemaJson = JSON.stringify(compactToolJsonSchema(targetTool));
    return {
      kind: 'error',
      targetToolId: targetTool.id,
      errorCode: 'VALIDATION_FAILED',
      message: `Некорректные аргументы для ${targetTool.id}: ${details}. Схема: ${schemaJson}`,
      rawInput: normalized.args,
    };
  }

  return targetTool.kind === 'write'
    ? { kind: 'write', targetToolId: targetTool.id, tool: targetTool, input: validated.data }
    : { kind: 'read', targetToolId: targetTool.id, tool: targetTool, input: validated.data };
}

/**
 * Маршрутизирует вызов инструмента моделью через фиксированный `tools[]` и универсальный `tools.call` (#1386):
 * - при вызове `tools.call({ toolId, arguments })` разворачивает обёртку в целевой инструмент из
 *   разрешённого сотруднику каталога `catalog` (права, фичефлаги и обязательность `card` уже проверены),
 *   нормализует строковые аргументы по JSON Schema и валидирует zod-схемой (при промахе возвращает
 *   компактную схему аргументов, чтобы модель исправилась за один шаг);
 * - при прямом вызове разрешает базовый набор `fixedIds` и уже найденные в прогоне `discoveredIds`
 *   (устойчивость к моделям вроде DeepSeek, которые могут вызвать найденный инструмент напрямую),
 *   применяя ту же нормализацию и валидацию со схемой (#1562).
 */
export function dispatchModelToolCall(
  call: LlmToolCall,
  catalog: readonly AssistantToolDefinition[],
  fixedIds: ReadonlySet<string>,
  discoveredIds: ReadonlySet<string>,
): DispatchedToolCall {
  const rawArgs = parseArgs(call.function.arguments);

  if (call.function.name === CALL_TOOL_ID) {
    if (!isRecord(rawArgs) || typeof rawArgs.toolId !== 'string' || !rawArgs.toolId.trim()) {
      return {
        kind: 'error',
        targetToolId: CALL_TOOL_ID,
        errorCode: 'VALIDATION_FAILED',
        message:
          'Передай toolId (строка) и arguments (JSON-объект). Например: {"toolId":"tasks.log_time","arguments":{...}}',
        rawInput: toSafeRecord(rawArgs),
      };
    }

    const targetId = rawArgs.toolId.trim();
    if (targetId.length > MAX_TOOL_ID_LENGTH) {
      return {
        kind: 'error',
        targetToolId: CALL_TOOL_ID,
        errorCode: 'VALIDATION_FAILED',
        message: `Идентификатор инструмента превышает ${MAX_TOOL_ID_LENGTH} символов. Вызови tools.search, чтобы получить точный toolId.`,
        rawInput: {},
      };
    }

    if (targetId === CALL_TOOL_ID || targetId === SEARCH_TOOL_ID) {
      return {
        kind: 'error',
        targetToolId: CALL_TOOL_ID,
        errorCode: 'ASSISTANT_TOOL_INVALID',
        message: 'Вызывай tools.search напрямую, без обёртки tools.call',
        rawInput: toSafeRecord(rawArgs),
      };
    }

    const targetTool = catalog.find((item) => item.id === targetId);
    if (!targetTool) {
      return {
        kind: 'error',
        targetToolId: targetId,
        errorCode: 'ASSISTANT_TOOL_UNKNOWN',
        message: `Инструмент «${targetId}» недоступен или не существует. Вызови tools.search, чтобы найти подходящее действие.`,
        rawInput: toSafeRecord(rawArgs.arguments),
      };
    }

    return validateDispatchedToolInput(targetTool, rawArgs.arguments);
  }

  const directId = call.function.name;
  const allowedDirect = fixedIds.has(directId) || discoveredIds.has(directId);
  const directTool = allowedDirect ? (catalog.find((item) => item.id === directId) ?? null) : null;
  if (!directTool) {
    return {
      kind: 'error',
      targetToolId: directId,
      errorCode: 'ASSISTANT_TOOL_UNKNOWN',
      message:
        'Такого действия нет в базовом наборе: найди нужный инструмент через tools.search и вызови его через tools.call.',
      rawInput: toSafeRecord(rawArgs),
    };
  }

  return validateDispatchedToolInput(directTool, rawArgs);
}
