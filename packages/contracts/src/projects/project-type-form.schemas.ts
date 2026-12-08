import { z } from 'zod';

import {
  isCustomFieldValueFilled,
  type CustomFieldValues,
} from '../custom-fields/custom-field-values.js';
import {
  fieldFormSlotSchema,
  formSlots,
  isFieldFormSlot,
  type FieldFormSlot,
} from '../custom-fields/field-form.schemas.js';
import { refineAttributeElements } from '../forms/attribute-form.js';
import {
  FORM_LAYOUT_LIMITS,
  formDecorIdSchema,
  formDecorSchema,
  formHeightSchema,
  formWidthSchema,
  formWindowWidthSchema,
  type FormDecor,
} from '../forms/form-layout.js';

/** Ограничения формы типа проекта (#631). */
export const PROJECT_TYPE_LIMITS = {
  /** Атрибутов в форме типа (слоты всех состояний). */
  fields: 30,
} as const;

/** Системные строки окна проекта (#496, Р3, В16). */
export const PROJECT_SYSTEM_KEYS = [
  'manager',
  'assistants',
  'observers',
  'portfolio',
  'visibility',
  'endDate',
  'description',
] as const;
export const projectSystemKeySchema = z.enum(PROJECT_SYSTEM_KEYS);
export type ProjectSystemKey = z.infer<typeof projectSystemKeySchema>;

export const projectSystemElementSchema = z
  .object({
    kind: z.literal('system'),
    key: projectSystemKeySchema,
    label: z.string().trim().min(1).max(60).nullable().optional(),
    width: formWidthSchema.optional(),
    height: formHeightSchema.optional(),
  })
  .strict();
export type ProjectSystemElement = z.infer<typeof projectSystemElementSchema>;

/** Элемент формы проекта «Состав проекта» (#468, ADR-0065 п.3):
 *  показывает дерево папок типа, предпросмотр с точечной правкой и исполнителей/сроки. */
export const projectCompositionElementSchema = z
  .object({
    kind: z.literal('project_composition'),
    id: formDecorIdSchema,
    label: z.string().trim().min(1).max(80).nullable().optional(),
  })
  .strict();
export type ProjectCompositionElement = z.infer<typeof projectCompositionElementSchema>;

/** Проверка, что элемент формы проекта является элементом «Состав проекта». */
export function isProjectCompositionElement(
  element: unknown,
): element is ProjectCompositionElement {
  return (
    element !== null &&
    typeof element === 'object' &&
    (element as { kind?: unknown }).kind === 'project_composition'
  );
}

/** Элемент окна проекта: слот атрибута, оформление, системная строка или «Состав проекта». */
export const projectTypeFormElementSchema = z.union([
  fieldFormSlotSchema,
  formDecorSchema,
  projectSystemElementSchema,
  projectCompositionElementSchema,
]);
export type ProjectTypeFormElement =
  FieldFormSlot | FormDecor | ProjectSystemElement | ProjectCompositionElement;

/** Проверка, что элемент формы проекта является системным полем. */
export function isProjectSystemElement(element: unknown): element is ProjectSystemElement {
  return (
    element !== null &&
    typeof element === 'object' &&
    (element as { kind?: unknown }).kind === 'system'
  );
}

/** Схема формы создания/правки типа проекта (#631, #496, #468). */
export const projectTypeFormSchema = z
  .object({
    fields: z
      .array(projectTypeFormElementSchema)
      .max(PROJECT_TYPE_LIMITS.fields + FORM_LAYOUT_LIMITS.decor + PROJECT_SYSTEM_KEYS.length + 1),
    /** Ширина окна создания проекта (#468): обычное или широкое. */
    windowWidth: formWindowWidthSchema.optional(),
  })
  .strict()
  .superRefine((form, ctx) => {
    refineAttributeElements(form.fields, ctx, {
      fields: PROJECT_TYPE_LIMITS.fields,
      decor: FORM_LAYOUT_LIMITS.decor,
    });
    const systemKeys = form.fields.filter(isProjectSystemElement).map((element) => element.key);
    if (new Set(systemKeys).size !== systemKeys.length) {
      ctx.addIssue({ code: 'custom', path: ['fields'], message: 'duplicate system element' });
    }
    const compositions = form.fields.filter(isProjectCompositionElement);
    if (compositions.length > 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['fields'],
        message: 'duplicate project composition element',
      });
    }
  });
export type ProjectTypeForm = z.infer<typeof projectTypeFormSchema>;

/** Умолчание: атрибутов нет. */
export const DEFAULT_PROJECT_TYPE_FORM: ProjectTypeForm = { fields: [] };

/** Толерантное чтение формы типа (`{}`/битое → умолчание). */
export function projectTypeFormOf(type: { form?: unknown }): ProjectTypeForm {
  const parsed = projectTypeFormSchema.safeParse(type.form);
  return parsed.success ? parsed.data : DEFAULT_PROJECT_TYPE_FORM;
}

/** Добавляет недостающие системные строки формы проекта в конец, сохраняя ширину окна. */
export function withProjectSystemElements(form: ProjectTypeForm): ProjectTypeForm {
  const present = new Set(form.fields.filter(isProjectSystemElement).map((element) => element.key));
  const missing = PROJECT_SYSTEM_KEYS.filter((key) => !present.has(key)).map(
    (key): ProjectSystemElement => ({ kind: 'system', key }),
  );
  return missing.length === 0 ? form : { ...form, fields: [...form.fields, ...missing] };
}

/** Эффективная форма типа: только живые определения атрибутов, декор, состав и системные строки. */
export function effectiveProjectTypeForm(
  type: { form?: unknown },
  definitions: readonly { id: string }[],
): ProjectTypeForm {
  const form = projectTypeFormOf(type);
  const known = new Set(definitions.map((definition) => definition.id));
  return withProjectSystemElements({
    ...form,
    fields: form.fields.filter(
      (element) => !isFieldFormSlot(element) || known.has(element.fieldId),
    ),
  });
}

/** Обязательные слоты формы типа (id атрибутов). */
export function requiredProjectFields(form: ProjectTypeForm): string[] {
  return formSlots(form)
    .filter((slot) => slot.state === 'required')
    .map((slot) => slot.fieldId);
}

/** Недостающие обязательные поля проекта при создании/правке. */
export function missingProjectFields(
  form: ProjectTypeForm,
  input: { customFields?: CustomFieldValues },
): string[] {
  return requiredProjectFields(form).filter(
    (fieldId) => !isCustomFieldValueFilled(input.customFields?.[fieldId]),
  );
}

/** Обязательные поля, которые патч пытается очистить. */
export function clearedProjectFields(
  requiredIds: readonly string[],
  values: Readonly<Record<string, unknown>>,
): string[] {
  return requiredIds.filter((id) => id in values && !isCustomFieldValueFilled(values[id]));
}
