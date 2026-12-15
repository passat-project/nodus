import { z } from 'zod';

import { moneyValueSchema, type MoneyValue } from '../custom-fields/custom-field-values.js';

/**
 * Универсальный AST-контракт условий фильтрации (#1319):
 * 2-уровневое дерево И/ИЛИ (без `z.lazy`), 14 операторов, относительные даты
 * и динамические токены оргструктуры. Единый для веба, моков MSW и API.
 */

/** Лимиты DoS-защиты и транспорта дерева фильтрации. */
export const FILTER_LIMITS = {
  /** Максимальная глубина дерева: корень (0) + вложенная группа (1). */
  maxDepth: 2,
  /** Максимум правил-листьев во всём дереве фильтрации. */
  maxRules: 20,
  /** Максимум элементов в массиве значений операторов `in` / `not_in`. */
  maxValuesPerRule: 50,
  /** Максимальная длина строкового значения для `contains` / `not_contains`. */
  maxSearchTextLength: 200,
  /** Потолок UTF-8 байт для `?filterTree=` в GET URL (защита от 414/431). */
  maxQueryBytes: 4_096,
  /** Потолок UTF-8 байт для `filterTree` в JSON-теле `POST/PATCH /views` и экспорта. */
  maxBodyTreeBytes: 16_384,
  /** Максимум видимых полей в панели быстрого фильтра. */
  maxVisibleFields: 40,
} as const;

/** Ключ поля в дереве фильтра: системное поле или `cf|ind|ancestor.<uuid>`. */
export const filterFieldKeySchema = z
  .string()
  .regex(/^(?:[a-z][a-zA-Z0-9_]{0,40}|(?:cf|ind|ancestor)\.[0-9a-f-]{36})$/);
export type FilterFieldKey = z.infer<typeof filterFieldKeySchema>;

/** Поддерживаемые операторы условий фильтрации (14 шт.). */
export const filterOpSchema = z.enum([
  'eq',
  'ne',
  'in',
  'not_in',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'contains',
  'not_contains',
  'empty',
  'not_empty',
  'date_relative',
]);
export type FilterOp = z.infer<typeof filterOpSchema>;

/** Пресеты относительных дат (вычисляются в часовом поясе компании). */
export const relativeDatePresetSchema = z.enum([
  'today',
  'yesterday',
  'tomorrow',
  'this_week',
  'last_week',
  'next_week',
  'this_month',
  'last_month',
  'last_n_days',
  'next_n_days',
]);
export type RelativeDatePreset = z.infer<typeof relativeDatePresetSchema>;

/** Значение оператора `date_relative`: поле `days` обязательно только для `*_n_days`. */
export const relativeDateValueSchema = z
  .object({
    preset: relativeDatePresetSchema,
    days: z.number().int().min(1).max(365).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const needsDays = val.preset === 'last_n_days' || val.preset === 'next_n_days';
    if (needsDays && val.days === undefined) {
      ctx.addIssue({ code: 'custom', message: 'days is required for *_n_days preset' });
    }
    if (!needsDays && val.days !== undefined) {
      ctx.addIssue({ code: 'custom', message: 'days is forbidden for fixed date preset' });
    }
  });
export type RelativeDateValue = z.infer<typeof relativeDateValueSchema>;

/** Динамический субъект в фильтрах по людям/отделам/ролям (#1319, фундамент #1444). */
export const actorTokenSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('me') }).strict(),
  z.object({ kind: z.literal('user'), id: z.uuid() }).strict(),
  z
    .object({
      kind: z.literal('department'),
      id: z.uuid(),
      includeSubdepartments: z.boolean(),
    })
    .strict(),
  z.object({ kind: z.literal('department_head'), id: z.uuid() }).strict(),
  z.object({ kind: z.literal('role'), id: z.uuid() }).strict(),
]);
export type ActorToken = z.infer<typeof actorTokenSchema>;

/** Канонический строковый ключ токена субъекта для карт разворота на сервере и клиенте. */
export function actorTokenKey(token: ActorToken): string {
  switch (token.kind) {
    case 'me':
      return 'me';
    case 'user':
      return `user:${token.id}`;
    case 'department':
      return `dept:${token.id}:${token.includeSubdepartments ? '1' : '0'}`;
    case 'department_head':
      return `head:${token.id}`;
    case 'role':
      return `role:${token.id}`;
  }
}

/** Проверка, является ли произвольное значение объектом `ActorToken`. */
export function isActorToken(value: unknown): value is ActorToken {
  return actorTokenSchema.safeParse(value).success;
}

/** Проверка, является ли значение денежным объектом `MoneyValue`. */
function isMoneyValue(value: unknown): value is MoneyValue {
  return (
    typeof value === 'object' &&
    value !== null &&
    'amount' in value &&
    'currencyId' in value &&
    typeof (value as { amount: unknown }).amount === 'number' &&
    typeof (value as { currencyId: unknown }).currencyId === 'string'
  );
}

/** Допустимая граница диапазона для оператора `between`. */
const betweenBoundSchema = z.union([z.string().max(100), z.number().finite(), moneyValueSchema]);

/** Значение диапазона `between`: обязательна хотя бы одна граница, у денег единая валюта. */
export const betweenValueSchema = z
  .object({
    from: betweenBoundSchema.optional(),
    to: betweenBoundSchema.optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.from === undefined && val.to === undefined) {
      ctx.addIssue({ code: 'custom', message: 'between requires from or to' });
      return;
    }
    if (isMoneyValue(val.from) && isMoneyValue(val.to)) {
      if (val.from.currencyId !== val.to.currencyId) {
        ctx.addIssue({ code: 'custom', message: 'between money bounds must share currencyId' });
      }
    }
  });
export type BetweenValue = z.infer<typeof betweenValueSchema>;

/** Скалярное значение для `eq` / `ne`. */
const scalarEqValueSchema = z.union([
  z.string().max(500),
  z.number().finite(),
  z.boolean(),
  moneyValueSchema,
  actorTokenSchema,
]);

/** Значение для порядковых сравнений `gt` / `gte` / `lt` / `lte`. */
const comparableValueSchema = z.union([z.number().finite(), z.string().max(100), moneyValueSchema]);

/** Массив значений для `in` / `not_in` (от 1 до `maxValuesPerRule`). */
const inArrayValueSchema = z
  .array(z.union([z.string().max(500), actorTokenSchema]))
  .min(1)
  .max(FILTER_LIMITS.maxValuesPerRule);

/** Текстовое значение для `contains` / `not_contains`. */
const containsValueSchema = z.string().min(1).max(FILTER_LIMITS.maxSearchTextLength);

/** Обобщённый тип значения правила фильтрации (сужается по оператору в `filterRuleSchema`). */
export const filterRuleValueSchema = z.union([
  scalarEqValueSchema,
  inArrayValueSchema,
  betweenValueSchema,
  relativeDateValueSchema,
]);
export type FilterRuleValue = z.infer<typeof filterRuleValueSchema>;

/** Одно правило-лист дерева фильтрации с валидацией соответствия `op` и `value`. */
export const filterRuleSchema = z
  .object({
    kind: z.literal('rule'),
    field: filterFieldKeySchema,
    op: filterOpSchema,
    value: filterRuleValueSchema.optional(),
  })
  .strict()
  .superRefine((rule, ctx) => {
    const check = (schema: z.ZodType, msg: string): void => {
      if (!schema.safeParse(rule.value).success) {
        ctx.addIssue({ code: 'custom', path: ['value'], message: msg });
      }
    };
    switch (rule.op) {
      case 'empty':
      case 'not_empty':
        if (rule.value !== undefined) {
          ctx.addIssue({
            code: 'custom',
            path: ['value'],
            message: `${rule.op} must not specify value`,
          });
        }
        return;
      case 'between':
        check(betweenValueSchema, 'between expects { from?, to? }');
        return;
      case 'date_relative':
        check(relativeDateValueSchema, 'date_relative expects RelativeDateValue');
        return;
      case 'in':
      case 'not_in':
        check(inArrayValueSchema, `${rule.op} expects non-empty array of string or ActorToken`);
        return;
      case 'eq':
      case 'ne':
        check(scalarEqValueSchema, `${rule.op} expects scalar, MoneyValue or ActorToken`);
        return;
      case 'gt':
      case 'gte':
      case 'lt':
      case 'lte':
        check(comparableValueSchema, `${rule.op} expects number, date string or MoneyValue`);
        return;
      case 'contains':
      case 'not_contains':
        check(containsValueSchema, `${rule.op} expects non-empty string <= 200 chars`);
        return;
    }
  });
export type FilterRule = z.infer<typeof filterRuleSchema>;

/** Логическая связка группы условий. */
export const filterLogicSchema = z.enum(['and', 'or']);
export type FilterLogic = z.infer<typeof filterLogicSchema>;

/** Вложенная группа условий (уровень глубины 1 — только правила-листья, без `z.lazy`). */
export const filterSubGroupSchema = z
  .object({
    kind: z.literal('group'),
    logic: filterLogicSchema,
    items: z.array(filterRuleSchema).max(FILTER_LIMITS.maxRules),
  })
  .strict();
export type FilterSubGroup = z.infer<typeof filterSubGroupSchema>;

/** Подсчитывает общее число правил-листьев в корневом дереве фильтрации. */
export function countFilterRules(group: {
  items: ReadonlyArray<FilterRule | FilterSubGroup>;
}): number {
  let total = 0;
  for (const item of group.items) {
    total += item.kind === 'rule' ? 1 : item.items.length;
  }
  return total;
}

/** Корневая группа условий фильтрации (глубина строго ≤ 2, всего правил ≤ 20). */
export const filterGroupSchema = z
  .object({
    kind: z.literal('group'),
    logic: filterLogicSchema,
    items: z.array(z.union([filterRuleSchema, filterSubGroupSchema])).max(FILTER_LIMITS.maxRules),
  })
  .strict()
  .superRefine((group, ctx) => {
    if (countFilterRules(group) > FILTER_LIMITS.maxRules) {
      ctx.addIssue({
        code: 'custom',
        path: ['items'],
        message: `too many filter rules (max ${FILTER_LIMITS.maxRules})`,
      });
    }
  });
export type FilterGroup = z.infer<typeof filterGroupSchema>;

/** Измеряет размер строки в UTF-8 байтах (корректно для кириллицы). */
export function utf8ByteLength(raw: string): number {
  return new TextEncoder().encode(raw).byteLength;
}

/** Query-параметр `?filterTree=` в GET URL (UTF-8 байты ≤ `FILTER_LIMITS.maxQueryBytes`). */
export const filterTreeQueryParam = z.string().transform((raw, ctx) => {
  if (utf8ByteLength(raw) > FILTER_LIMITS.maxQueryBytes) {
    ctx.addIssue({
      code: 'custom',
      message: `filterTree exceeds ${FILTER_LIMITS.maxQueryBytes} UTF-8 bytes`,
    });
    return z.NEVER;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    ctx.addIssue({ code: 'custom', message: 'invalid JSON in filterTree' });
    return z.NEVER;
  }
  const result = filterGroupSchema.safeParse(parsed);
  if (!result.success) {
    ctx.addIssue({ code: 'custom', message: 'invalid filterTree payload' });
    return z.NEVER;
  }
  return result.data;
});

/** Проверка `filterTree` в JSON-теле `POST/PATCH /views` и экспорта (≤ 16 КБ UTF-8). */
export const filterTreeBodySchema = filterGroupSchema.superRefine((tree, ctx) => {
  if (utf8ByteLength(JSON.stringify(tree)) > FILTER_LIMITS.maxBodyTreeBytes) {
    ctx.addIssue({
      code: 'custom',
      message: `filterTree body exceeds ${FILTER_LIMITS.maxBodyTreeBytes} UTF-8 bytes`,
    });
  }
});

/** Нормализует дерево фильтрации: убирает пустые вложенные группы; возвращает `null` для пустого корня. */
export function normalizeFilterTree(tree: FilterGroup | null | undefined): FilterGroup | null {
  if (!tree) return null;
  const items: Array<FilterRule | FilterSubGroup> = [];
  for (const item of tree.items) {
    if (item.kind === 'rule') {
      items.push(item);
    } else if (item.items.length > 0) {
      items.push(item);
    }
  }
  if (items.length === 0) return null;
  return { kind: 'group', logic: tree.logic, items };
}

/** Извлекает все уникальные `ActorToken` из одного или нескольких деревьев фильтрации. */
export function extractActorTokens(
  trees: FilterGroup | ReadonlyArray<FilterGroup | null | undefined> | null | undefined,
): ActorToken[] {
  const list = Array.isArray(trees) ? trees : trees ? [trees] : [];
  const seen = new Map<string, ActorToken>();
  const collectRule = (rule: FilterRule): void => {
    if (rule.value === undefined) return;
    if (Array.isArray(rule.value)) {
      for (const el of rule.value) {
        if (isActorToken(el)) seen.set(actorTokenKey(el), el);
      }
    } else if (isActorToken(rule.value)) {
      seen.set(actorTokenKey(rule.value), rule.value);
    }
  };
  for (const tree of list) {
    if (!tree) continue;
    for (const item of tree.items) {
      if (item.kind === 'rule') {
        collectRule(item);
      } else {
        for (const sub of item.items) collectRule(sub);
      }
    }
  }
  return [...seen.values()];
}
