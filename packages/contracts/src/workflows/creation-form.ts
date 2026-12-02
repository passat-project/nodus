import { z } from 'zod';

import type { CustomFieldDefinition } from '../custom-fields/custom-field.schemas.js';
import { customFieldIdOfKey, customFieldKeySchema } from '../custom-fields/custom-field-key.js';
import { formulaNodeSchema } from '../custom-fields/formula.js';
import {
  customFieldValueSchemaOf,
  isCustomFieldValueFilled,
  moneyValueSchema,
} from '../custom-fields/custom-field-values.js';
import { formLocksSchema, isLockableKey } from '../forms/field-lock.js';
import {
  checkFormDecor,
  FORM_LAYOUT_LIMITS,
  formDecorSchema,
  formFieldLayoutShape,
  isFormDecor,
  type FormDecor,
} from '../forms/form-layout.js';
import { ui } from '../i18n/ru.js';
import type { ProcessCategory } from './process-type.schemas.js';
import type { WorkflowProblem } from './workflow-document.schemas.js';

/**
 * Форма создания — окно узла «Создание» документа маршрута (#432, ADR-0024
 * п.5): упорядоченный список слотов, публикуется версиями вместе с
 * маршрутом. Общая грамматика (исключение patterns.md): редактор веба, моки
 * и сервер обязаны видеть одни и те же правила — `checkCreationForm`
 * возвращает те же коды проблем, что показывает чип публикации.
 *
 * Слот: `{ key, label, required, preset }`. `preset ≠ null` — поле скрыто и
 * заполняется сервером на всех путях создания; своё название слота (В3)
 * переименовывает поле ТОЛЬКО в окне, атрибут в карточке не меняется.
 */

/** Чипы-блоки под полями окна (реестр закрыт: расширение — новый вид блока). */
export const creationChipSchema = z.enum(['checklist', 'planned']);
export type CreationChip = z.infer<typeof creationChipSchema>;

/** Системные поля задачи, которые можно вынести в окно создания. */
export const taskCreationSystemKeySchema = z.enum([
  'description',
  'assignee',
  'coexecutors',
  'observers',
  'deadline',
  'priority',
  'project',
]);
export type TaskCreationSystemKey = z.infer<typeof taskCreationSystemKeySchema>;

/** Системные поля письма, которые можно вынести в форму создания (#464,
 *  решение владельца 09.11.2026: общий редактор окон без задачных блоков). */
export const letterCreationSystemKeySchema = z.enum([
  'counterparty',
  'signer',
  'project',
  'replyTo',
  'mainDocument',
  'attachments',
  'confidential',
]);
export type LetterCreationSystemKey = z.infer<typeof letterCreationSystemKeySchema>;

/** Системные ключи формы создания письма в порядке выбора. */
export const LETTER_CREATION_SYSTEM_KEYS = letterCreationSystemKeySchema.options;

/** Системные ключи в порядке выбора (группа «Системные» в редакторе формы). */
export const TASK_CREATION_SYSTEM_KEYS = taskCreationSystemKeySchema.options;

/** Ключ слота: системное поле задачи/письма или атрибут `cf.<uuid>`. */
export const creationFieldKeySchema = z.union([
  taskCreationSystemKeySchema,
  letterCreationSystemKeySchema,
  customFieldKeySchema,
]);
export type CreationFieldKey = z.infer<typeof creationFieldKeySchema>;

/** Скрытое значение (пресет): текст, список, число, флаг или деньги. Тип
 *  конкретного поля проверяет `checkCreationForm` (одна грамматика). */
export const creationPresetSchema = z.union([
  z.string().max(5000),
  z.array(z.string()).max(50),
  z.number(),
  z.boolean(),
  moneyValueSchema,
]);
export type CreationPreset = z.infer<typeof creationPresetSchema>;

export const creationFieldSlotSchema = z
  .object({
    key: creationFieldKeySchema,
    /** Своё название поля в форме (В3); null — стандартное или роль. */
    label: z.string().trim().min(1).max(60).nullable(),
    /** Обязательно при создании: без значения «Создать» неактивна, сервер — 422. */
    required: z.boolean(),
    /** Скрытое поле с предустановленным значением; null — поле видно. */
    preset: creationPresetSchema.nullable(),
    /** Формула-подстановка (#632, Р12): значение считается при открытии окна,
     *  человек может поправить; в тело создания едет значением. */
    formula: formulaNodeSchema.nullable().optional(),
    /** Ограничение даты при создании (#437): `'today'` — не раньше «сегодня
     *  компании» (`COMPANY_TIMEZONE`); разрешено только для атрибутов `date` /
     *  `datetime` и системного поля `deadline` (без скрытого пресета). */
    minDate: z.enum(['today']).nullable().optional(),
    /** Раскладка в окне (#496, Р1): подсказка, ширина, высота текста. */
    ...formFieldLayoutShape,
  })
  .strict();
export type CreationFieldSlot = z.infer<typeof creationFieldSlotSchema>;

/** Лимиты формы — подсказки редактора берут числа отсюда. */
export const CREATION_FORM_LIMITS = {
  fields: 30,
  chips: 5,
  label: 60,
  presetText: 5000,
  presetList: 50,
  /** Элементов оформления (#496). */
  decor: FORM_LAYOUT_LIMITS.decor,
} as const;

/** Элемент окна создания (#496, Р3): поле-слот или оформление. */
export const creationElementSchema = z.union([creationFieldSlotSchema, formDecorSchema]);
export type CreationElement = CreationFieldSlot | FormDecor;

/** Элемент — поле-слот (не оформление). */
export function isCreationSlot(element: CreationElement): element is CreationFieldSlot {
  return !isFormDecor(element);
}

const creationElementsSchema = z
  .array(creationElementSchema)
  .max(CREATION_FORM_LIMITS.fields + CREATION_FORM_LIMITS.decor)
  .superRefine((elements, ctx) => {
    const decor = elements.filter(isFormDecor).length;
    if (elements.length - decor > CREATION_FORM_LIMITS.fields) {
      ctx.addIssue({ code: 'custom', message: 'too many fields' });
    }
    if (decor > CREATION_FORM_LIMITS.decor) {
      ctx.addIssue({ code: 'custom', message: 'too many decor elements' });
    }
  });

export const creationFormSchema = z
  .object({
    /** Порядок окна: поля и оформление одним списком (#496, Р1/Р2). */
    fields: creationElementsSchema,
    chips: z.array(creationChipSchema).max(5),
    /** Формула названия (#496, Р7): при видимом названии подставляется при
     *  открытии окна; при `hideTitle: true` (#437) считается сервером при
     *  сохранении после выдачи номеров (с фолбэком «Тип №номер»). */
    titleFormula: formulaNodeSchema.nullable().optional(),
    /** Скрыть поле названия в окне создания (#437): сотрудник не придумывает
     *  название вручную — сервер собирает его при сохранении. */
    hideTitle: z.boolean().optional(),
    /** Замки окна создания (#496, Р4): закрепить после создания. */
    locks: formLocksSchema.optional(),
  })
  .strict();
export type CreationForm = z.infer<typeof creationFormSchema>;

/** Поле названия скрыто в окне создания — название генерирует сервер (#437). */
export function isTitleHidden(form: Pick<CreationForm, 'hideTitle'> | null | undefined): boolean {
  return form?.hideTitle === true;
}

/** Поля-слоты формы без оформления — ЕДИНСТВЕННЫЙ способ читать слоты
 *  (#496, Пакет 0): ключи, обязательность, пресеты, формулы. */
export function creationSlots(form: Pick<CreationForm, 'fields'>): CreationFieldSlot[] {
  return form.fields.filter(isCreationSlot);
}

/** Форма по умолчанию: у задачи — экспресс-форма, у письма (#464) — поля
 *  исходящего без задачных блоков и чипов. */
export function defaultCreationForm(category: ProcessCategory): CreationForm {
  if (category === 'task') {
    return {
      fields: ['description', 'assignee', 'deadline', 'project'].map((key) => ({
        key: key as CreationFieldKey,
        label: null,
        required: false,
        preset: null,
      })),
      chips: ['checklist', 'planned'],
    };
  }
  return {
    fields: [
      { key: 'counterparty', label: null, required: true, preset: null },
      { key: 'signer', label: null, required: false, preset: null },
      { key: 'project', label: null, required: false, preset: null },
      { key: 'replyTo', label: null, required: false, preset: null },
      { key: 'mainDocument', label: null, required: false, preset: null },
      { key: 'attachments', label: null, required: false, preset: null },
      { key: 'confidential', label: null, required: false, preset: null },
    ],
    chips: [],
  };
}

/** Эффективная форма: опубликованная или форма по умолчанию. Битая
 *  читается толерантно — как умолчание (не ошибка экрана, Р2). */
export function effectiveCreationForm(raw: unknown, category: ProcessCategory): CreationForm {
  if (raw === null || raw === undefined) return defaultCreationForm(category);
  const parsed = creationFormSchema.safeParse(raw);
  return parsed.success ? parsed.data : defaultCreationForm(category);
}

/** «Обязательно» доступно всем, кроме ответственного, приоритета и флага
 *  конфиденциальности: у них всегда есть значение (Р2). */
export function requiredAllowed(key: CreationFieldKey): boolean {
  return key !== 'assignee' && key !== 'priority' && key !== 'confidential';
}

/** Скрытое значение: недоступно сроку, файловым слотам и связи «ответ на». */
export function presetAllowed(key: CreationFieldKey): boolean {
  return (
    key !== 'deadline' &&
    key !== 'mainDocument' &&
    key !== 'attachments' &&
    key !== 'replyTo' &&
    key !== 'signer'
  );
}

/** Ограничение «не раньше сегодня» (#437): доступно только полям даты (`deadline`,
 *  атрибуты типа `date` или `datetime`). */
export function minDateAllowed(
  key: CreationFieldKey,
  definitions?: readonly Pick<CustomFieldDefinition, 'id' | 'type'>[],
): boolean {
  if (key === 'deadline') return true;
  const fieldId = customFieldIdOfKey(key);
  if (fieldId === null) return false;
  const def = definitions?.find((d) => d.id === fieldId);
  return def ? def.type === 'date' || def.type === 'datetime' : false;
}

/** Роли, чьи названия переопределяются настройками типа (`config.card`). */
const ROLE_OF_KEY = {
  assignee: 'assignee',
  coexecutors: 'coexecutor',
  observers: 'observer',
} as const;

export interface SlotLabelContext {
  /** Названия ролей из «Настроек типа» (Р3): «Постановщик» → «Заявитель». */
  roleLabels?: Partial<Record<'creator' | 'assignee' | 'coexecutor' | 'observer', string | null>>;
  /** Определения области — имя атрибута для слота `cf.<id>`. */
  definitions?: readonly Pick<CustomFieldDefinition, 'id' | 'name'>[];
}

/** Подпись слота (Р3): своё название → название роли из типа → стандартное
 *  (i18n или имя атрибута). Атрибут в карточке форма не переименовывает. */
export function slotLabel(slot: CreationFieldSlot, ctx: SlotLabelContext = {}): string {
  if (slot.label !== null && slot.label.trim().length > 0) return slot.label;
  const role = ROLE_OF_KEY[slot.key as keyof typeof ROLE_OF_KEY];
  const roleLabel = role ? ctx.roleLabels?.[role] : null;
  if (roleLabel && roleLabel.trim().length > 0) return roleLabel;
  const fieldId = customFieldIdOfKey(slot.key);
  if (fieldId !== null) {
    return ctx.definitions?.find((d) => d.id === fieldId)?.name ?? ui.taskCreate.unknownField;
  }
  if ((LETTER_CREATION_SYSTEM_KEYS as readonly string[]).includes(slot.key)) {
    return ui.letters.createForm.fields[slot.key as LetterCreationSystemKey];
  }
  return ui.taskCreate.fields[slot.key as TaskCreationSystemKey];
}

/** Факты проверки формы: реестр атрибутов, привязка к типу, живые
 *  сотрудники и наличие модуля проектов (Р2, Р4, Р8). Глобального скрытия
 *  нет (О2 #631): «спрятать» = снять привязку или слот hidden у места. */
export interface CreationFormFacts {
  category: ProcessCategory;
  customFields: {
    /** id живых атрибутов. */
    active: ReadonlySet<string>;
    /** id атрибутов, привязанных к типу (Р8). */
    inType: ReadonlySet<string>;
  };
  /** Определения: тип и настройки значения для проверки пресета. */
  definitions?: readonly Pick<CustomFieldDefinition, 'id' | 'type' | 'settings'>[];
  /** Доступны ли проекты (модуль #52); по умолчанию — да. */
  projectsAvailable?: boolean;
  /** Живые сотрудники — пресеты ответственного, соисполнителей, наблюдателей. */
  activeUserIds?: ReadonlySet<string>;
}

function creationProblem(code: WorkflowProblem['code'], creationField: string): WorkflowProblem {
  return { code, severity: 'error', creationField };
}

/** Годится ли пресет полю по типу значения (Р2, Р4). */
function presetFits(
  key: CreationFieldKey,
  preset: CreationPreset,
  facts: CreationFormFacts,
): boolean {
  if (key === 'description') return typeof preset === 'string';
  if (key === 'priority') {
    return typeof preset === 'string' && ['low', 'normal', 'high', 'urgent'].includes(preset);
  }
  if (key === 'project' || key === 'counterparty') {
    return typeof preset === 'string' && z.uuid().safeParse(preset).success;
  }
  if (key === 'confidential') return typeof preset === 'boolean';
  if (key === 'assignee') {
    if (typeof preset !== 'string' || !z.uuid().safeParse(preset).success) return false;
    return facts.activeUserIds ? facts.activeUserIds.has(preset) : true;
  }
  if (key === 'coexecutors' || key === 'observers') {
    if (!Array.isArray(preset)) return false;
    if (preset.length === 0 || preset.length > CREATION_FORM_LIMITS.presetList) return false;
    if (preset.some((id) => !z.uuid().safeParse(id).success)) return false;
    if (new Set(preset).size !== preset.length) return false;
    return facts.activeUserIds ? preset.every((id) => facts.activeUserIds!.has(id)) : true;
  }
  const fieldId = customFieldIdOfKey(key);
  const definition = fieldId ? facts.definitions?.find((d) => d.id === fieldId) : undefined;
  if (!definition) return true;
  return customFieldValueSchemaOf(definition).safeParse(preset).success;
}

/**
 * Проверка формы создания: ошибки запрещают публикацию, предупреждений нет —
 * форма либо работает, либо публикация отклоняется с понятным перечнем.
 * Порядок детерминирован: слоты в порядке формы, правила в порядке кодов.
 */
export function checkCreationForm(form: CreationForm, facts: CreationFormFacts): WorkflowProblem[] {
  const problems: WorkflowProblem[] = [];
  const seen = new Set<string>();

  for (const slot of creationSlots(form)) {
    const key = slot.key;
    if (seen.has(key)) problems.push(creationProblem('creation_duplicate_field', key));
    seen.add(key);

    const fieldId = customFieldIdOfKey(key);
    if (fieldId !== null) {
      if (!facts.customFields.active.has(fieldId)) {
        problems.push(creationProblem('custom_field_unknown', key));
        continue;
      }
      if (!facts.customFields.inType.has(fieldId)) {
        problems.push(creationProblem('custom_field_not_in_type', key));
      }
    } else {
      // Системные ключи разделены по категориям (#464): задачный ключ у письма
      // (или письменный у задачи) недопустим.
      const allowedSystem: readonly string[] =
        facts.category === 'letter' ? LETTER_CREATION_SYSTEM_KEYS : TASK_CREATION_SYSTEM_KEYS;
      if (!allowedSystem.includes(key)) {
        problems.push(creationProblem('creation_field_unavailable', key));
      } else if (key === 'project' && facts.projectsAvailable === false) {
        problems.push(creationProblem('creation_field_unavailable', key));
      }
    }

    if (slot.preset !== null) {
      if (!presetAllowed(key)) {
        problems.push(creationProblem('creation_preset_not_allowed', key));
      } else if (slot.required) {
        problems.push(creationProblem('creation_hidden_required', key));
      } else if (!presetFits(key, slot.preset, facts)) {
        problems.push(creationProblem('creation_preset_invalid', key));
      }
    } else if (slot.required && !requiredAllowed(key)) {
      problems.push(creationProblem('creation_required_not_allowed', key));
    }

    if (slot.minDate === 'today') {
      const allowed =
        slot.preset === null &&
        (key === 'deadline' ||
          (facts.definitions !== undefined
            ? minDateAllowed(key, facts.definitions)
            : fieldId !== null));
      if (!allowed) {
        problems.push(creationProblem('creation_min_date_not_allowed', key));
      }
    }
  }

  // Оформление (#496, Р8): пустой заголовок/пояснение не публикуется.
  for (const id of checkFormDecor(form.fields)) {
    problems.push(creationProblem('form_decor_empty', id));
  }
  // Замки окна создания (#496, Р4/Р8): ключ — системное поле из списка или
  // атрибут, привязанный к типу.
  for (const lock of form.locks ?? []) {
    const fieldId = customFieldIdOfKey(lock.key);
    if (!isLockableKey(lock.key)) {
      problems.push(creationProblem('form_lock_key_invalid', lock.key));
    } else if (fieldId !== null && !facts.customFields.active.has(fieldId)) {
      problems.push(creationProblem('custom_field_unknown', lock.key));
    } else if (fieldId !== null && !facts.customFields.inType.has(fieldId)) {
      problems.push(creationProblem('form_lock_field_not_in_type', lock.key));
    }
  }

  return problems;
}

/** «Заполнено» ли значение слота — общая грамматика с окном создания. */
export function isCreationValueFilled(key: CreationFieldKey, value: unknown): boolean {
  if (key === 'description') return typeof value === 'string' && value.trim().length > 0;
  if (key === 'coexecutors' || key === 'observers') {
    return Array.isArray(value) && value.length > 0;
  }
  if (customFieldIdOfKey(key) !== null) return isCustomFieldValueFilled(value);
  return value !== null && value !== undefined && value !== '';
}
