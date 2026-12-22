import { z } from 'zod';

import { formulaNodeSchema } from './formula.js';
import { checkDefinitionShape } from './custom-field-shape.js';

export { checkDefinitionShape, type CustomFieldShapeIssue } from './custom-field-shape.js';
import { numberSeriesRuleSchema } from '../workflows/number-series.schemas.js';
import { NUMBER_TEMPLATE_LIMITS } from '../workflows/number-series.schemas.js';
import { numberIssuerSchema } from '../workflows/number-series-api.schemas.js';

import { customFieldValueSchema, CUSTOM_FIELD_LIMITS } from './custom-field-values.js';
import { customFieldRefSchema } from './custom-field-refs.js';
import { filterTreeBodySchema } from '../lists/filter-query.schemas.js';

/**
 * Реестр определений атрибутов портала (#631, ADR-0037 п.2): одно
 * определение на весь портал — много мест. Название уникально глобально
 * (без учёта регистра), адресация — стабильный `id` (значения JSONB) и
 * внутренний `number` (формулы #632, людям не показывается). Привязки
 * «Где используется» — к типам процессов, типам проектов и видам папок.
 */

/** Модуль-фильтр реестра: где атрибут используется. `company` — глобальные
 *  переменные; `employee` — атрибуты карточек сотрудников (#814): действуют
 *  на всех сотрудников, привязок не имеют; «Реестры» добавит #636, до него
 *  не показываются (В6). */
export const customFieldModuleSchema = z.enum([
  'task',
  'letter',
  'project',
  'node',
  'registry',
  'resource',
  'company',
  'employee',
]);
export type CustomFieldModule = z.infer<typeof customFieldModuleSchema>;

/** Тип поля (Р1, #1748): базовый тип сущности без парных множественных дублей.
 *  Множественность задаётся единым флагом `settings.multiple` для 9 списковых
 *  и ссылочных типов; «Многострочный» (`text` → `long_text`) остаётся типом.
 *  `counter` (#630, Р1): значение-номер, только чтение; пишет движок
 *  (пост-функция `assign_number`), ручной ввод запрещён (Р10). */
export const customFieldTypeSchema = z.enum([
  'text',
  'long_text',
  'number',
  'money',
  'date',
  'datetime',
  'duration',
  'bool',
  'enum',
  'user',
  'department',
  'project',
  'counterparty',
  'task',
  'letter',
  'node',
  'registry_row',
  'link',
  'counter',
]);
export type CustomFieldType = z.infer<typeof customFieldTypeSchema>;

/** 9 списковых и ссылочных типов, поддерживающих режим «Несколько значений» (#1748). */
export const MULTIPLE_CAPABLE_FIELD_TYPES = [
  'enum',
  'user',
  'department',
  'project',
  'counterparty',
  'task',
  'letter',
  'node',
  'registry_row',
] as const satisfies readonly CustomFieldType[];
export type MultipleCapableFieldType = (typeof MULTIPLE_CAPABLE_FIELD_TYPES)[number];

const MULTIPLE_CAPABLE_SET: ReadonlySet<string> = new Set(MULTIPLE_CAPABLE_FIELD_TYPES);

/** Проверяет, допускает ли тип атрибута настройку `settings.multiple`. */
export function isMultipleCapableType(
  type: CustomFieldType | string,
): type is MultipleCapableFieldType {
  return MULTIPLE_CAPABLE_SET.has(type);
}

/** 7 ссылочных типов, поддерживающих встроенный фильтр выбора `settings.filterTree` (#1749). */
export const FILTERABLE_REF_FIELD_TYPES = [
  'project',
  'task',
  'letter',
  'counterparty',
  'user',
  'node',
  'registry_row',
] as const satisfies readonly CustomFieldType[];
export const filterableRefFieldTypeSchema = z.enum(FILTERABLE_REF_FIELD_TYPES);
export type FilterableRefFieldType = z.infer<typeof filterableRefFieldTypeSchema>;

const FILTERABLE_REF_SET: ReadonlySet<string> = new Set(FILTERABLE_REF_FIELD_TYPES);

/** Проверяет, поддерживает ли тип атрибута встроенный конструктор фильтра `settings.filterTree`. */
export function isFilterableRefType(
  type: CustomFieldType | string,
): type is FilterableRefFieldType {
  return FILTERABLE_REF_SET.has(type);
}

/** Единый предикат множественности атрибута (#1748). */
export function isMultipleCustomField(definition: {
  type: CustomFieldType | string;
  settings?: { multiple?: boolean } | null;
}): boolean {
  return isMultipleCapableType(definition.type) && definition.settings?.multiple === true;
}

/** Настройки типа: точность числа, валюта денег, справочник списка, целевой реестр,
 *  множественный выбор (#1748) и встроенный фильтр выбора ссылочных сущностей (#1749). */
export const customFieldSettingsSchema = z
  .object({
    precision: z.number().int().min(0).max(6).optional(),
    currencyId: z.uuid().nullable().optional(),
    dictionaryId: z.uuid().optional(),
    /** Идентификатор целевого реестра для типа `registry_row` (#636, неизменен после создания). */
    registryId: z.uuid().optional(),
    /** Режим «Несколько значений» для 9 списковых и ссылочных типов (#1748). */
    multiple: z.boolean().optional(),
    /** Универсальный фильтр допустимых значений для 7 ссылочных типов (#1749, AST #1319). */
    filterTree: filterTreeBodySchema.nullable().optional(),
  })
  .strict();
export type CustomFieldSettings = z.infer<typeof customFieldSettingsSchema>;

/** Правка настроек: справочник списка и целевой реестр после создания неизменны (Р3). */
export const customFieldSettingsPatchSchema = z
  .object({
    precision: z.number().int().min(0).max(6).optional(),
    currencyId: z.uuid().nullable().optional(),
    /** Переключение множественного режима (#1748): `false → true` всегда; `true → false` при отсутствии 2+ значений. */
    multiple: z.boolean().optional(),
    /** Обновление или снятие (`null`) фильтра выбора ссылочного атрибута (#1749). */
    filterTree: filterTreeBodySchema.nullable().optional(),
  })
  .strict();
export type CustomFieldSettingsPatch = z.infer<typeof customFieldSettingsPatchSchema>;

/** Запрос живого предпросмотра фильтра определения атрибута (`POST /custom-fields/filter-preview`, #1749). */
export const customFieldFilterPreviewBodySchema = z
  .object({
    type: filterableRefFieldTypeSchema,
    registryId: z.uuid().optional(),
    filterTree: filterTreeBodySchema.nullable().optional(),
  })
  .strict();
export type CustomFieldFilterPreviewBody = z.infer<typeof customFieldFilterPreviewBodySchema>;

/** Ответ предпросмотра фильтра определения атрибута (#1749). */
export const customFieldFilterPreviewResponseSchema = z
  .object({
    /** Количество доступных текущему пользователю записей, подходящих под фильтр. */
    count: z.number().int().min(0),
    /** Есть ли в дереве динамические токены оргструктуры (`me` / отдел / роль). */
    hasDynamicActor: z.boolean(),
    /** Предупреждения (например, правило ссылается на удалённый кастомный атрибут целевой сущности). */
    warnings: z.array(z.string()),
  })
  .strict();
export type CustomFieldFilterPreviewResponse = z.infer<
  typeof customFieldFilterPreviewResponseSchema
>;

/** Умолчание: статическое значение или «подразделение автора» (снимок, Р5). */
export const customFieldDefaultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('static'), value: customFieldValueSchema }).strict(),
  z.object({ kind: z.literal('author_department') }).strict(),
]);
export type CustomFieldDefault = z.infer<typeof customFieldDefaultSchema>;

/** Справочник списка в DTO определения (подпись вариантов в редакторе). */
export const customFieldDictionaryRefSchema = z
  .object({
    id: z.uuid(),
    code: z.string().min(1),
    name: z.string().min(1),
    isSystem: z.boolean(),
  })
  .strict();
export type CustomFieldDictionaryRef = z.infer<typeof customFieldDictionaryRefSchema>;

/** «Где используется» (Р3): привязки определения к местам. Глобальная
 *  переменная (isCompany) привязок не имеет — все списки пусты. */
export const customFieldBindingsSchema = z
  .object({
    /** Типы задач и писем (формы создания, карточки, окна переходов). */
    processTypeIds: z.array(z.uuid()).max(200),
    /** Типы проектов (форма типа проекта, диалоги проекта). */
    projectTypeIds: z.array(z.uuid()).max(200),
    /** Виды папок (форма вида, окно создания папки). */
    nodeKindIds: z.array(z.uuid()).max(200),
    /** Реестры (#636: колонки и формы строк реестров). */
    registryIds: z.array(z.uuid()).max(200).default([]),
    /** Типы ресурсов (#470: опциональные поля формы бронирования). */
    resourceTypeIds: z.array(z.uuid()).max(200).default([]),
    /** Карточка сотрудника (#814) — место использования без цели: атрибут
     *  появляется у всех сотрудников, значение у каждого своё и вводится
     *  вручную. Один атрибут может стоять и здесь, и в местах-записях:
     *  значения независимы. */
    employeeCard: z.boolean().default(false),
  })
  .strict();
export type CustomFieldBindings = z.infer<typeof customFieldBindingsSchema>;

export const EMPTY_CUSTOM_FIELD_BINDINGS: CustomFieldBindings = {
  processTypeIds: [],
  projectTypeIds: [],
  nodeKindIds: [],
  registryIds: [],
  resourceTypeIds: [],
  employeeCard: false,
};

/** «Карточка сотрудника» — единственное место использования (#814): значения
 *  живут только в профиле, в формах и формулах записей такого атрибута нет.
 *  Атрибут с галочкой И местом-записью — обычный: в записях он работает. */
export function isEmployeeOnlyCard(definition: {
  bindings: Pick<
    CustomFieldBindings,
    'employeeCard' | 'processTypeIds' | 'projectTypeIds' | 'nodeKindIds'
  > & { registryIds?: readonly string[]; resourceTypeIds?: readonly string[] };
}): boolean {
  const {
    employeeCard,
    processTypeIds,
    projectTypeIds,
    nodeKindIds,
    registryIds,
    resourceTypeIds,
  } = definition.bindings;
  return (
    employeeCard &&
    processTypeIds.length === 0 &&
    projectTypeIds.length === 0 &&
    nodeKindIds.length === 0 &&
    (registryIds?.length ?? 0) === 0 &&
    (resourceTypeIds?.length ?? 0) === 0
  );
}

/** Нумерация counter-атрибута (#630, модель v3): сводка правила серии 1:1 с
 *  определением — правило ОДНО на атрибут. В DTO определения —
 *  readonly-гидрация (правится PATCH определения с телом-правилом);
 *  `preview` — пример номера по текущему виду, `issuedCount` — сколько
 *  номеров выдано всеми счетами (после первой выдачи условия «отдельно для»
 *  и «начинать заново» не меняются — 409 `NUMBER_RULE_LOCKED`).
 *
 *  КОГДА выдаётся номер — у каждого типа из «Кто получает номер» свой
 *  способ (вердикт владельца 08.11: «проекты во время создания, письмо во
 *  время регистрации, задача во время выдачи»): `onCreate` — цели привязок,
 *  получающие номер при создании записи и при смене типа/вида на этот;
 *  `issuers` — кнопки опубликованных маршрутов (настраиваются в редакторе
 *  процесса, здесь только чтение). Кто первым заполнил поле — тот выдал. */
export const customFieldNumberingSchema = z
  .object({
    rule: numberSeriesRuleSchema,
    onCreate: z.array(z.uuid()).max(200),
    preview: z.string().min(1),
    issuedCount: z.number().int().min(0),
    /** Сколько существующих записей отмеченных типов ещё без номера —
     *  повод предложить «Выдать номера существующим». */
    withoutNumber: z.number().int().min(0).optional(),
    issuers: z.array(numberIssuerSchema).optional(),
  })
  .strict();
export type CustomFieldNumbering = z.infer<typeof customFieldNumberingSchema>;

export const customFieldDefinitionSchema = z.object({
  id: z.uuid(),
  /** Внутренний номер (Р2): выдаётся системой при создании, не переиспользуется,
   *  в интерфейсе не показывается; адрес атрибута в формулах #632. */
  number: z.number().int().min(1),
  type: customFieldTypeSchema,
  name: z.string().min(1).max(60),
  hint: z.string().max(300).nullable(),
  settings: customFieldSettingsSchema,
  dictionary: customFieldDictionaryRefSchema.nullable(),
  defaultValue: customFieldDefaultSchema.nullable(),
  /** Ссылки статического умолчания (сотрудник, вариант, валюта…): имена для
   *  колонки «По умолчанию» и окна атрибута, как `customFieldRefs` детали (Р6). */
  defaultRefs: z.array(customFieldRefSchema),
  /** Флаг «индексировать для отчётов» (Р9): материализация — по триггеру (Н4). */
  reportIndexed: z.boolean(),
  /** Глобальная переменная (Р7, категория «Глобальная переменная» — как в
   *  Битриксе): значений у записей не принимает, привязок не имеет; значение
   *  одно на компанию, правит администратор из реестра атрибутов. */
  isCompany: z.boolean(),
  /** Значение глобальной переменной (грамматика типа); у обычных атрибутов —
   *  null. Изменение — событие definition_changed {fields:['companyValue']}. */
  companyValue: customFieldValueSchema.nullable(),
  /** Ссылки значения глобальной переменной (имена для показа): сервер
   *  гидрирует их глазами актёра. Поле производное — старые моки/клиенты
   *  могут его не присылать (пусто = имени нет). */
  companyRefs: z.array(customFieldRefSchema).optional(),
  bindings: customFieldBindingsSchema,
  /** Обязательный при приглашении сотрудника (#815): только у атрибута с
   *  местом «Карточка сотрудника». Значение проверяется при приглашении и
   *  прямом создании сотрудника; на существующих не ретроактивен.
   *  Опционально в DTO: старые моки/клиенты могут не присылать (= false),
   *  сервер всегда отдаёт колонку. */
  requiredOnInvite: z.boolean().optional(),
  /** Формулы типа/вида по привязкам (#632, Р6): ключ — id цели привязки
   *  (тип процесса, тип проекта, вид папки), значение — AST. Формула живёт
   *  на привязке «атрибут × место», а не на атрибуте: у одного атрибута в
   *  разных местах разные формулы. */
  bindingFormulas: z.record(z.uuid(), formulaNodeSchema).optional(),
  /** Категории процессов, к типам которых привязан атрибут (#632, Р9):
   *  решающий сигнал для колонок видов — в список задач идут task-атрибуты,
   *  в список писем — letter-атрибуты. Производное поле (сервер считает по
   *  привязкам); старые моки могут его не присылать. */
  processCategories: z.array(z.enum(['task', 'letter'])).optional(),
  /** Правило нумерации counter-атрибута (#630): null у не-счётчиков и у
   *  счётчика без настроенного правила (незавершённая настройка — публикация
   *  маршрута с таким полем отклоняется, Р5). Производное поле: старые
   *  моки/клиенты могут не присылать (= нет правила). */
  numbering: customFieldNumberingSchema.nullable().optional(),
  sortOrder: z.number().int().min(0),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type CustomFieldDefinition = z.infer<typeof customFieldDefinitionSchema>;

/** `GET /custom-fields/definitions?module=` — массив без курсора (О9 ADR-0029,
 *  потолок портала держит размер); `module` — фильтр по привязке/категории. */
export const listCustomFieldsQuerySchema = z.object({
  module: customFieldModuleSchema.optional(),
});
export type ListCustomFieldsQuery = z.infer<typeof listCustomFieldsQuerySchema>;

/**
 * `GET /custom-fields/definitions/:id/usage` — агрегат последствий удаления
 * (окно «Что удалится», Р8): значения по видам сущностей, формы создания,
 * маршруты (окна, гейты, условия решающих), привязки, глобальное значение.
 * Удаление разрешено всегда — usage информирует, не блокирует.
 */
export { customFieldUsageSchema, type CustomFieldUsage } from './custom-field-usage.schemas.js';

function refineShape(
  body: {
    type: CustomFieldType;
    settings?: CustomFieldSettings;
    defaultValue?: CustomFieldDefault | null;
  },
  ctx: z.RefinementCtx,
): void {
  for (const issue of checkDefinitionShape(
    body.type,
    body.settings ?? {},
    body.defaultValue ?? null,
  )) {
    ctx.addIssue({ code: 'custom', path: [issue.path], message: issue.message });
  }
}

export const createCustomFieldBodySchema = z
  .object({
    type: customFieldTypeSchema,
    name: z.string().trim().min(1).max(60),
    hint: z.string().trim().max(300).optional(),
    settings: customFieldSettingsSchema.default({}),
    defaultValue: customFieldDefaultSchema.nullable().optional(),
    reportIndexed: z.boolean().default(false),
    isCompany: z.boolean().default(false),
    /** Обязательный при приглашении (#815): только вместе с
     *  `bindings.employeeCard` (доменная 422 на сервере). */
    requiredOnInvite: z.boolean().default(false),
    /** Привязки сразу (диалог одношаговый): живые цели своих видов
     *  (проверяет сервер — 422 CUSTOM_FIELD_BINDING_INVALID). Глобальной
     *  переменной привязки запрещены — доменная 422 на сервере (не 400
     *  схемы: это семантика, а не форма запроса). «Карточка сотрудника»
     *  (#814) — место использования без цели: счётчик в ней недоступен
     *  (422 на сервере), остальные механики относятся к местам-записям. */
    bindings: customFieldBindingsSchema.optional(),
    bindingFormulas: z.record(z.uuid(), formulaNodeSchema).optional(),
    /** Правило нумерации counter-атрибута (#630): только при
     *  type='counter' (иначе доменная 422 на сервере); счётчик без правила
     *  создаётся, но маршрут с ним не публикуется. Совместимость с
     *  привязками — 422 `NUMBER_CONTAINER_UNREACHABLE`. */
    numbering: numberSeriesRuleSchema.optional(),
    /** Цели привязок, получающие номер при создании (и смене типа/вида на
     *  этот). Не привязанная цель, «при создании» письма со счётом по месту
     *  или с полями письма в номере — 422 `NUMBER_TRIGGER_INVALID`. */
    numberingOnCreate: z.array(z.uuid()).max(200).optional(),
    /** «Следующий номер» сквозного счёта при создании (без условий
     *  «отдельно для»): продолжение нумерации из Excel в текущем периоде, в
     *  той же транзакции. У счетов с условиями — «Текущие счета». */
    numberingNext: z.number().int().min(1).max(NUMBER_TEMPLATE_LIMITS.value).optional(),
  })
  .strict()
  .superRefine((body, ctx) => {
    refineShape(body, ctx);
  });
export type CreateCustomFieldBody = z.infer<typeof createCustomFieldBodySchema>;

export const updateCustomFieldBodySchema = z
  .object({
    name: z.string().trim().min(1).max(60).optional(),
    hint: z.string().trim().max(300).nullable().optional(),
    type: customFieldTypeSchema.optional(),
    settings: customFieldSettingsPatchSchema.optional(),
    defaultValue: customFieldDefaultSchema.nullable().optional(),
    reportIndexed: z.boolean().optional(),
    /** Обязательный при приглашении (#815): только вместе с
     *  `bindings.employeeCard` (доменная 422 на сервере). */
    requiredOnInvite: z.boolean().optional(),
    /** Полный набор привязок (замена целиком); точечные привязки —
     *  PUT/DELETE .../bindings/:kind/:targetId. */
    bindings: customFieldBindingsSchema.optional(),
    bindingFormulas: z.record(z.uuid(), formulaNodeSchema).optional(),
    /** Правило нумерации counter-атрибута (#630): замена целиком; только
     *  для type='counter' (иначе доменная 422 на сервере). После первой
     *  выдачи меняются только вид номера, шаг и старт новых счетов — смена
     *  условий «отдельно для» или периода — 409 `NUMBER_RULE_LOCKED`. */
    numbering: numberSeriesRuleSchema.optional(),
    /** «При создании» по типам — замена целиком (см. create). */
    numberingOnCreate: z.array(z.uuid()).max(200).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'empty update' });
export type UpdateCustomFieldBody = z.infer<typeof updateCustomFieldBodySchema>;

/** Порядок атрибутов портала (реестр, карточки, фильтры, окна): ids = ровно
 *  все атрибуты портала (продуктового лимита нет, В7 — потолок-страховка). */
export const reorderCustomFieldsBodySchema = z
  .object({
    ids: z.array(z.uuid()).min(1).max(CUSTOM_FIELD_LIMITS.portal),
  })
  .strict();
export type ReorderCustomFieldsBody = z.infer<typeof reorderCustomFieldsBodySchema>;

/** Вид места привязки в пути API (`PUT/DELETE .../bindings/:kind/:targetId`). */
export const customFieldBindingKindSchema = z.enum([
  'process-type',
  'project-type',
  'node-kind',
  'registry-kind',
  'resource-type',
]);
export type CustomFieldBindingKind = z.infer<typeof customFieldBindingKindSchema>;

/** `PUT /custom-fields/definitions/:id/company-value` — значение глобальной
 *  переменной (Р7): грамматика типа, null — очистить (не задано); для
 *  не-глобального атрибута — 422. Идемпотентно (Idempotency-Key). */
export const customFieldCompanyValueBodySchema = z
  .object({ value: customFieldValueSchema.nullable() })
  .strict();
export type CustomFieldCompanyValueBody = z.infer<typeof customFieldCompanyValueBodySchema>;
