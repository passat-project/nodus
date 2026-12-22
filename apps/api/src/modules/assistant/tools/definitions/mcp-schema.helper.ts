import type { ToolActionField } from '../tool-definition.js';

/** Потолок сериализованного JSON аргументов внешнего MCP-вызова. */
export const MAX_MCP_ARGS_BYTES = 4_096;
/** Максимальная глубина вложенности аргументов внешнего MCP-вызова. */
export const MAX_MCP_ARGS_DEPTH = 4;

/**
 * Очищает внешние строки от MCP-сервера (имя сервера, описание инструмента):
 * удаляет управляющие символы, сжимает переводы строк, нейтрализует маркеры `<data`.
 */
export function sanitizeMcpText(raw: string, maxLen: number): string {
  const cleaned = raw
    .replace(/[\r\n\t]+/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/<(\s*\/?\s*data\b)/gi, '[data]')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

/**
 * Проверяет глубину и размер JSON-аргументов и сверяет их с `inputSchema` (JSON Schema)
 * инструмента MCP. Возвращает текст ошибки или `null`, если аргументы валидны.
 */
export function validateMcpArgs(
  args: Record<string, unknown>,
  schema: Record<string, unknown> | null,
): string | null {
  if (depthOf(args, 0) > MAX_MCP_ARGS_DEPTH) {
    return `Слишком большая глубина аргументов (максимум ${MAX_MCP_ARGS_DEPTH})`;
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(args);
  } catch {
    return 'Аргументы не сериализуются в JSON';
  }
  if (Buffer.byteLength(serialized, 'utf8') > MAX_MCP_ARGS_BYTES) {
    return `Размер аргументов превышает лимит ${MAX_MCP_ARGS_BYTES} байт`;
  }
  if (!schema) return null;
  return checkObjectSchema(args, schema, '');
}

function depthOf(value: unknown, current: number): number {
  if (current > MAX_MCP_ARGS_DEPTH) return current;
  if (Array.isArray(value)) {
    let max = current + 1;
    for (const item of value) {
      max = Math.max(max, depthOf(item, current + 1));
    }
    return max;
  }
  if (value !== null && typeof value === 'object') {
    let max = current + 1;
    for (const item of Object.values(value)) {
      max = Math.max(max, depthOf(item, current + 1));
    }
    return max;
  }
  return current;
}

function checkObjectSchema(
  value: Record<string, unknown>,
  schema: Record<string, unknown>,
  prefix: string,
): string | null {
  const required = Array.isArray(schema.required)
    ? schema.required.filter((item): item is string => typeof item === 'string')
    : [];
  for (const key of required) {
    if (!Object.hasOwn(value, key) || value[key] === undefined) {
      return `Отсутствует обязательный параметр: ${prefix}${key}`;
    }
  }
  const properties =
    schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties)
      ? (schema.properties as Record<string, unknown>)
      : null;
  if (schema.additionalProperties === false && properties) {
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(properties, key)) {
        return `Недопустимый параметр: ${prefix}${key}`;
      }
    }
  }
  if (properties) {
    for (const [key, propSchema] of Object.entries(properties)) {
      if (!Object.hasOwn(value, key) || value[key] === undefined) continue;
      if (!propSchema || typeof propSchema !== 'object' || Array.isArray(propSchema)) continue;
      const err = checkValueSchema(
        value[key],
        propSchema as Record<string, unknown>,
        `${prefix}${key}`,
      );
      if (err) return err;
    }
  }
  return null;
}

function checkValueSchema(
  value: unknown,
  schema: Record<string, unknown>,
  path: string,
): string | null {
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    return `Недопустимое значение параметра ${path}`;
  }
  const expectedType = typeof schema.type === 'string' ? schema.type : null;
  if (!expectedType) return null;
  if (expectedType === 'string' && typeof value !== 'string') {
    return `Параметр ${path} должен быть строкой`;
  }
  if (expectedType === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) {
    return `Параметр ${path} должен быть числом`;
  }
  if (expectedType === 'integer' && (typeof value !== 'number' || !Number.isInteger(value))) {
    return `Параметр ${path} должен быть целым числом`;
  }
  if (expectedType === 'boolean' && typeof value !== 'boolean') {
    return `Параметр ${path} должен быть логическим значением`;
  }
  if (expectedType === 'array') {
    if (!Array.isArray(value)) return `Параметр ${path} должен быть массивом`;
    const itemSchema =
      schema.items && typeof schema.items === 'object' && !Array.isArray(schema.items)
        ? (schema.items as Record<string, unknown>)
        : null;
    if (itemSchema) {
      for (let i = 0; i < value.length; i += 1) {
        const err = checkValueSchema(value[i], itemSchema, `${path}[${i}]`);
        if (err) return err;
      }
    }
  }
  if (expectedType === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return `Параметр ${path} должен быть объектом`;
    }
    return checkObjectSchema(value as Record<string, unknown>, schema, `${path}.`);
  }
  return null;
}

/** Собирает поля карточки подтверждения для внешнего MCP-инструмента. */
export function formatMcpActionFields(
  serverName: string,
  toolName: string,
  input: Record<string, unknown>,
): ToolActionField[] {
  const fields: ToolActionField[] = [
    { label: 'Сервер MCP', value: serverName.slice(0, 120) },
    { label: 'Инструмент', value: toolName.slice(0, 120) },
  ];
  const entries = Object.entries(input).filter(([, raw]) => raw !== undefined);
  for (const [key, raw] of entries.slice(0, 10)) {
    const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
    if (!text) continue;
    fields.push({ label: key.slice(0, 60), value: text });
  }
  if (entries.length > 10) {
    fields.push({ label: 'Ещё параметров', value: String(entries.length - 10) });
  }
  return fields;
}

/** Извлекает нормализованные http(s) URL из произвольного текста (вопроса пользователя или выдачи поиска). */
export function extractHttpUrls(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s<>"')\]}`]+/gi) ?? [];
  const out: string[] = [];
  for (const raw of matches) {
    // Срезаем хвостовую пунктуацию Markdown/предложения.
    const cleaned = raw.replace(/[.,;:!?]+$/, '');
    const normalized = normalizeFetchUrl(cleaned);
    if (normalized) out.push(normalized);
  }
  return [...new Set(out)];
}

/** Нормализует URL для сопоставления в белом списке `web_fetch_exa` (без `#hash`, lowercase host). */
export function normalizeFetchUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    parsed.hash = '';
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    return `${parsed.origin.toLowerCase()}${pathname}${parsed.search}`;
  } catch {
    return null;
  }
}
