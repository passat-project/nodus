import { z } from 'zod';

import type { CustomFieldDefinition, CustomFieldType } from './custom-field.schemas.js';
import { parseUncPath } from './unc-path.js';

/**
 * Грамматика значений кастомных полей (#431, ADR-0029) — ОДНА для веба,
 * моков и сервера (исключение «общая грамматика» из patterns.md): веб строит
 * подсказки редакторов, MSW даёт те же отказы, сервер проверяет на границе.
 * Значения живут в JSONB по id определения (`cf.<uuid>` в окнах и гейтах);
 * пустое не хранится — `null` в правке удаляет ключ.
 */

/** Лимиты модуля (значения — контракт, UI берёт подсказки отсюда). */
export const CUSTOM_FIELD_LIMITS = {
  /** Технический потолок атрибутов на портал (страховка от зацикленного
   *  скрипта: реестр грузится массивом целиком); продуктового лимита нет
   *  (В7) — в UI не светится. */
  portal: 1000,
  /** Элементов «Списка (несколько)» и «Сотрудников (несколько)». */
  multi: 50,
  /** Текст (одна строка). */
  text: 500,
  /** Многострочный текст. */
  longText: 5000,
  /** Ссылка/путь. */
  link: 2000,
  /** Модуль суммы (деньги и числа). */
  amount: 1e12,
  /** Продолжительность, минуты. */
  duration: 100_000,
  /** Текст значения в событии (long_text обрезается). */
  eventText: 500,
  /** Полей в одном разделе окна перехода. */
  windowFields: 12,
  /** Ключей в гейте «Заполнены поля». */
  gateFields: 20,
  /** Изменений в событии `task.updated`. */
  changes: 50,
  /** Формулы (#632): глубина AST. */
  formulaDepth: 12,
  /** Формулы (#632): узлов в формуле. */
  formulaNodes: 60,
  /** Формулы (#632): источников в формуле. */
  formulaSources: 8,
  /** Формулы (#632): знаков в строковом литерале. */
  formulaText: 500,
  /** Формулы (#632): записей в выборке агрегата. */
  formulaSelection: 500,
  /** Формулы (#632): глубина волны пересчёта (защита от живого цикла). */
  formulaCascadeDepth: 8,
  /** Формулы (AUD-020): вычисленных узлов на один `evaluate` — бюджет. */
  formulaEvaluationNodes: 50_000,
} as const;

/** Деньги: сумма + валюта (элемент системного справочника `currency`). */
export const moneyValueSchema = z
  .object({
    amount: z.number().finite().min(-1e12).max(1e12),
    currencyId: z.uuid(),
  })
  .strict();
export type MoneyValue = z.infer<typeof moneyValueSchema>;

/** Общая форма значения (DTO, граница HTTP): тип поля знает валидатор; верхние
 *  границы защищают от раздувания JSONB до потиповой проверки. */
export const customFieldValueSchema = z.union([
  z.string().max(CUSTOM_FIELD_LIMITS.longText),
  z.number().finite(),
  z.boolean(),
  z.array(z.string().max(200)).max(CUSTOM_FIELD_LIMITS.multi),
  moneyValueSchema,
]);
export type CustomFieldValue = z.infer<typeof customFieldValueSchema>;

/** Значения сущности по id определения (JSONB-колонка). */
export const customFieldValuesSchema = z.record(z.uuid(), customFieldValueSchema);
export type CustomFieldValues = z.infer<typeof customFieldValuesSchema>;

/** Ввод значений на границе HTTP: общая форма, ≤ 50 ключей (создание, окно). */
export const customFieldValuesInputSchema = z
  .record(z.uuid(), customFieldValueSchema)
  .refine((v) => Object.keys(v).length <= 50, { message: 'more than 50 fields' });

/** Патч значений: `null` — очистить поле (PATCH задачи, окно перехода). */
export const customFieldValuesPatchSchema = z
  .record(z.uuid(), customFieldValueSchema.nullable())
  .refine((v) => Object.keys(v).length <= 50, { message: 'more than 50 fields' });

/** Сколько знаков после запятой у числа. Сравниваем с десятичным
 *  округлением через `toFixed` и допуском на двоичный шум ОТ ВЕЛИЧИНЫ
 *  (не от масштабированного значения): прежний допуск `1e-6 * |value*factor|`
 *  рос вместе с суммой и полностью отключал проверку на крупных числах
 *  (денежное поле принимало 999999999.999). Единый предикат для сервера,
 *  моков и редактора: клиент не должен пропускать то, что API отвергнет. */
export function hasDecimalPrecision(value: number, precision: number): boolean {
  const rounded = Number(value.toFixed(precision));
  const tolerance = Number.EPSILON * Math.max(1, Math.abs(value)) * 2;
  return Math.abs(rounded - value) <= tolerance;
}

const amountSchema = (precision: number) =>
  z
    .number()
    .finite()
    .min(-CUSTOM_FIELD_LIMITS.amount)
    .max(CUSTOM_FIELD_LIMITS.amount)
    .refine((v) => hasDecimalPrecision(v, precision), { message: 'too many decimal places' });

const linkSchema = z
  .string()
  .trim()
  .min(1)
  .max(CUSTOM_FIELD_LIMITS.link)
  .refine((v) => !/\p{Cc}/u.test(v), { message: 'control characters' })
  .refine((v) => /^https?:\/\/\S+$/i.test(v) || parseUncPath(v) !== null, {
    message: 'link must be http(s) url or unc path',
  });

const multiSchema = z
  .array(z.uuid())
  .min(1)
  .max(CUSTOM_FIELD_LIMITS.multi)
  .refine((v) => new Set(v).size === v.length, { message: 'duplicate items' });

/**
 * Схема значения конкретного определения: тип + настройки. Используется
 * сервером (проверка на границе), моками и веб-редакторами (подсказки).
 */
export function customFieldValueSchemaOf(
  definition: Pick<CustomFieldDefinition, 'type' | 'settings'>,
): z.ZodType<CustomFieldValue> {
  switch (definition.type) {
    case 'text':
      return z
        .string()
        .trim()
        .min(1)
        .max(CUSTOM_FIELD_LIMITS.text)
        .refine((v) => !/[\r\n]/.test(v), { message: 'single line' });
    case 'long_text':
      return z.string().trim().min(1).max(CUSTOM_FIELD_LIMITS.longText);
    case 'number':
      return amountSchema(definition.settings.precision ?? 0);
    case 'money':
      return moneyValueSchema.refine((v) => hasDecimalPrecision(v.amount, 2), {
        message: 'too many decimal places',
      });
    case 'date':
      return z.iso
        .date()
        .refine((v) => !v.startsWith('0000-'), { message: 'year 0000 is invalid' });
    case 'datetime':
      return z.iso
        .datetime()
        .refine((v) => !v.startsWith('0000-'), { message: 'year 0000 is invalid' });
    case 'duration':
      return z.number().int().min(1).max(CUSTOM_FIELD_LIMITS.duration);
    case 'bool':
      return z.literal(true);
    case 'enum':
    case 'user':
    case 'department':
    case 'project':
    case 'counterparty':
    case 'task':
    case 'letter':
    case 'node':
    case 'registry_row':
      return definition.settings?.multiple === true ? multiSchema : z.uuid();
    case 'link':
      return linkSchema;
    case 'counter':
      // Выданный номер — строка («Вх-2026/118», «Изм. 3»); пишет только
      // движок (#630, Р10), ручной PATCH отклоняет сервер (422) — грамматика
      // нужна чтению значений и фильтру «содержит».
      return z.string().trim().min(1).max(CUSTOM_FIELD_LIMITS.text);
  }
}

/**
 * Нормализует значение по схеме определения (в т.ч. применяет `.trim()` для
 * `text`/`long_text`/`link`/`counter`): при успехе возвращает `parsed.data`,
 * при несовпадении типа — исходное значение без потери ошибки валидации.
 */
export function normalizeCustomFieldValue(
  definition: Pick<CustomFieldDefinition, 'type' | 'settings'>,
  value: CustomFieldValue,
): CustomFieldValue {
  const parsed = customFieldValueSchemaOf(definition).safeParse(value);
  return parsed.success ? parsed.data : value;
}

/** Нормализует словарь значений по определениям (сохраняя ключи без определений как есть). */
export function normalizeCustomFieldValues(
  definitions: readonly Pick<CustomFieldDefinition, 'id' | 'type' | 'settings'>[],
  values: CustomFieldValues,
): CustomFieldValues {
  const byId = new Map(definitions.map((definition) => [definition.id, definition]));
  const result: CustomFieldValues = {};
  for (const [fieldId, value] of Object.entries(values)) {
    const definition = byId.get(fieldId);
    result[fieldId] = definition ? normalizeCustomFieldValue(definition, value) : value;
  }
  return result;
}

/** Ссылочный/списковый тип, способный хранить UUID или массив UUID (#1748). */
const UUID_REF_TYPES = new Set<CustomFieldType>([
  'enum',
  'user',
  'department',
  'project',
  'counterparty',
  'task',
  'letter',
  'node',
  'registry_row',
]);

/**
 * Толерантное чтение (Р3/ADR-0029, #1748): несовместимое хранимое значение — не
 * ошибка экрана, а «не задано» (undefined).
 * - При `multiple: true` старый скалярный UUID читается как `[uuid]`.
 * - При `multiple: false` одиночный массив `[uuid]` (после сужения) читается как `uuid`.
 */
export function readCustomFieldValue(
  definition: Pick<CustomFieldDefinition, 'type' | 'settings'>,
  raw: unknown,
): CustomFieldValue | undefined {
  if (raw === null || raw === undefined) return undefined;
  const parsed = customFieldValueSchemaOf(definition).safeParse(raw);
  if (parsed.success) return parsed.data;
  if (UUID_REF_TYPES.has(definition.type)) {
    if (definition.settings?.multiple === true && z.uuid().safeParse(raw).success) {
      return [raw as string];
    }
    if (
      definition.settings?.multiple !== true &&
      Array.isArray(raw) &&
      raw.length === 1 &&
      z.uuid().safeParse(raw[0]).success
    ) {
      return raw[0] as string;
    }
  }
  return undefined;
}

/** «Пустой» маркер из дефисов/пробелов (`—`, `–`, `−`, `‐`, `‑` и комбинации):
 *  легаси-пустота в строковых значениях. Для формул, фильтров и «заполнено»
 *  это пусто (#632); при записи реестр нормализует маркер в null — новые
 *  дефисы в БД не попадают. Один предикат на все слои (движок/API/веб). */
const EMPTY_DASH_MARKER = /^[\s\u2010-\u2015\u2212-]+$/;

export function isDashOnlyMarker(value: unknown): boolean {
  return typeof value === 'string' && EMPTY_DASH_MARKER.test(value);
}

/** «Заполнено»: непустая строка/массив, число (в т.ч. 0), деньги, `true`;
 *  дефис-маркер — не заполнено (пустое значение не считается значением). */
export function isCustomFieldValueFilled(raw: unknown): boolean {
  if (raw === null || raw === undefined) return false;
  if (typeof raw === 'string') return raw.trim().length > 0 && !isDashOnlyMarker(raw);
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return Number.isFinite(raw);
  if (Array.isArray(raw)) return raw.length > 0;
  if (typeof raw === 'object') return moneyValueSchema.safeParse(raw).success;
  return false;
}

/**
 * Совпадают ли значения атрибута (Р5 #632): повторная запись того же
 * значения — не «вписал руками», формулу она не снимает. `null` и
 * `undefined` — одно и то же «пусто»; массивы сравниваются поэлементно,
 * деньги — по сумме и валюте (порядок ключей JSON не важен).
 */
export function sameCustomFieldValue(left: unknown, right: unknown): boolean {
  if (left === null || left === undefined) return right === null || right === undefined;
  if (right === null || right === undefined) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((item, index) => item === right[index]);
  }
  if (typeof left === 'object' || typeof right === 'object') {
    if (typeof left !== 'object' || typeof right !== 'object') return false;
    const a = left as Partial<MoneyValue>;
    const b = right as Partial<MoneyValue>;
    return a.amount === b.amount && a.currencyId === b.currencyId;
  }
  return left === right;
}

/** Белый список смены типа (Р3, #1748): только `text → long_text`; множественность
 *  переключается через `settings.multiple`, не сменой типа. */
const TYPE_WIDENING: Partial<Record<CustomFieldType, CustomFieldType>> = {
  text: 'long_text',
};

export function isCompatibleTypeChange(from: CustomFieldType, to: CustomFieldType): boolean {
  return from === to || TYPE_WIDENING[from] === to;
}

/** Вид ссылки-значения: URL открывается в браузере, путь — в десктопе (#558). */
export function linkKindOf(value: unknown): 'url' | 'path' | null {
  if (typeof value !== 'string') return null;
  if (/^https?:\/\//i.test(value)) return 'url';
  if (value.startsWith('\\\\')) return 'path';
  return null;
}

/** Изменение значения поля для события `task.updated` (Р12). */
export const customFieldChangeSchema = z
  .object({
    fieldId: z.uuid(),
    from: customFieldValueSchema.nullable(),
    to: customFieldValueSchema.nullable(),
  })
  .strict();

export interface CustomFieldChange {
  fieldId: string;
  from: CustomFieldValue | null;
  to: CustomFieldValue | null;
}

/**
 * Патч значений по определениям области: `null` — очистить; чужой ключ,
 * несовместимое значение и больше лимита ключей — ошибка (strict).
 */
export function buildValuesPatchSchema(
  definitions: readonly CustomFieldDefinition[],
  opts: { max?: number } = {},
): z.ZodType<Record<string, CustomFieldValue | null>> {
  const byId = new Map(definitions.map((d) => [d.id, d]));
  const max = opts.max ?? 50;
  return z.record(z.uuid(), customFieldValueSchema.nullable()).superRefine((values, ctx) => {
    const keys = Object.keys(values);
    if (keys.length > max) {
      ctx.addIssue({ code: 'custom', message: `more than ${max} fields` });
      return;
    }
    for (const [fieldId, value] of Object.entries(values)) {
      const definition = byId.get(fieldId);
      if (!definition) {
        ctx.addIssue({ code: 'custom', path: [fieldId], message: 'unknown field' });
        continue;
      }
      if (value === null) continue;
      const parsed = customFieldValueSchemaOf(definition).safeParse(value);
      if (!parsed.success) {
        ctx.addIssue({ code: 'custom', path: [fieldId], message: 'invalid value' });
      }
    }
  });
}

/** Ввод значений при создании сущности (≤ 50 ключей, без null). */
export function buildValuesInputSchema(
  definitions: readonly CustomFieldDefinition[],
  opts: { max?: number } = {},
): z.ZodType<Record<string, CustomFieldValue>> {
  const patch = buildValuesPatchSchema(definitions, opts);
  return patch.refine((values) => Object.values(values).every((v) => v !== null), {
    message: 'null is not allowed on create',
  }) as z.ZodType<Record<string, CustomFieldValue>>;
}
