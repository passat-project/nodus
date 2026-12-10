import type { AssistantToolDefinition } from './tool-definition.js';
import { compactToolJsonSchema } from './tool-embedding-text.js';

/** Максимальная глубина рекурсии при схемо-ориентированной нормализации аргументов `tools.call`. */
const MAX_COERCION_DEPTH = 6;
/** Опасные ключи прототипа, запрещённые при нормализации JSON-аргументов (`__proto__` / prototype pollution). */
const DANGEROUS_OBJECT_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

/** Упрощённый фрагмент JSON Schema для приведения строковых значений аргументов (#1386). */
interface JsonSchemaNode {
  type?: string | readonly string[];
  properties?: Record<string, JsonSchemaNode>;
  items?: JsonSchemaNode;
  anyOf?: readonly JsonSchemaNode[];
  oneOf?: readonly JsonSchemaNode[];
}

/** Проверяет, является ли значение обычным JSON-объектом (не `null` и не массивом). */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Возвращает множество допустимых примитивных/составных типов JSON Schema (включая `anyOf`/`oneOf`). */
function allowedSchemaTypes(node: JsonSchemaNode | undefined): Set<string> {
  const types = new Set<string>();
  if (!node) return types;
  if (typeof node.type === 'string') {
    types.add(node.type);
  } else if (Array.isArray(node.type)) {
    for (const item of node.type) {
      if (typeof item === 'string') types.add(item);
    }
  }
  for (const branch of [...(node.anyOf ?? []), ...(node.oneOf ?? [])]) {
    for (const item of allowedSchemaTypes(branch)) types.add(item);
  }
  return types;
}

/** Находит первую ветку схемы с `properties` или `items` (поддержка nullable `anyOf`/`oneOf`). */
function unwrapContainerNode(
  node: JsonSchemaNode | undefined,
  kind: 'object' | 'array',
): JsonSchemaNode | undefined {
  if (!node) return undefined;
  if (kind === 'object' && node.properties) return node;
  if (kind === 'array' && node.items) return node;
  for (const branch of [...(node.anyOf ?? []), ...(node.oneOf ?? [])]) {
    if (kind === 'object' && branch.properties) return branch;
    if (kind === 'array' && branch.items) return branch;
  }
  return undefined;
}

/**
 * Приводит JSON-закодированные строки к типам JSON Schema целевого инструмента (паттерн Macro PR #14720):
 * модели при вызове универсального `tools.call({ toolId, arguments })` иногда передают числа (`"120"`),
 * булевы (`"true"`) или массивы/объекты (`"[\"a\"]"`) как строки. Приведение применяется ТОЛЬКО если
 * целевая схема НЕ ожидает `string`, и безопасно оставляет исходное значение при ошибке разбора.
 */
function coerceBySchema(value: unknown, node: JsonSchemaNode | undefined, depth: number): unknown {
  if (!node || depth > MAX_COERCION_DEPTH || value === null || value === undefined) {
    return value;
  }

  const types = allowedSchemaTypes(node);

  if (typeof value === 'string' && !types.has('string')) {
    const trimmed = value.trim();
    if ((types.has('integer') || types.has('number')) && trimmed.length > 0) {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed) && (!types.has('integer') || Number.isInteger(parsed))) {
        return parsed;
      }
    }
    if (types.has('boolean')) {
      if (trimmed === 'true') return true;
      if (trimmed === 'false') return false;
    }
    if ((types.has('array') || types.has('object')) && trimmed.length > 0) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (types.has('array') && Array.isArray(parsed)) {
          return coerceBySchema(parsed, node, depth + 1);
        }
        if (types.has('object') && isPlainObject(parsed)) {
          return coerceBySchema(parsed, node, depth + 1);
        }
      } catch {
        // Невалидный JSON оставляем как есть — финальный zod.safeParse вернёт точную ошибку.
      }
    }
    return value;
  }

  if (Array.isArray(value)) {
    const arrayNode = unwrapContainerNode(node, 'array');
    if (!arrayNode?.items) return value;
    return value.map((item) => coerceBySchema(item, arrayNode.items, depth + 1));
  }

  if (isPlainObject(value)) {
    const objectNode = unwrapContainerNode(node, 'object');
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (DANGEROUS_OBJECT_KEYS.has(key)) continue;
      const propSchema =
        objectNode?.properties && Object.hasOwn(objectNode.properties, key)
          ? objectNode.properties[key]
          : undefined;
      out[key] = propSchema ? coerceBySchema(item, propSchema, depth + 1) : item;
    }
    return out;
  }

  return value;
}

/** Результат разбора и схемо-ориентированной нормализации аргументов для `tools.call`. */
export type NormalizedCallArgsResult =
  { ok: true; args: Record<string, unknown> } | { ok: false; message: string };

/**
 * Разбирает `arguments` вызова `tools.call` (принимает объект или JSON-строку объекта)
 * и приводит строковые значения полей к типам схемы `targetTool` перед строгой zod-валидацией.
 */
export function normalizeCallToolArgs(
  rawArguments: unknown,
  targetTool: AssistantToolDefinition,
): NormalizedCallArgsResult {
  let obj: unknown = rawArguments;
  if (obj === undefined) {
    obj = {};
  } else if (typeof obj === 'string') {
    const trimmed = obj.trim();
    if (trimmed.length === 0) {
      obj = {};
    } else {
      try {
        obj = JSON.parse(trimmed) as unknown;
      } catch {
        return { ok: false, message: 'Поле arguments должно быть корректным JSON-объектом' };
      }
    }
  }
  if (!isPlainObject(obj)) {
    return {
      ok: false,
      message: 'Поле arguments должно быть JSON-объектом (не массивом и не null)',
    };
  }
  const schema = compactToolJsonSchema(targetTool) as JsonSchemaNode;
  const coerced = coerceBySchema(obj, schema, 0);
  return { ok: true, args: isPlainObject(coerced) ? coerced : obj };
}
