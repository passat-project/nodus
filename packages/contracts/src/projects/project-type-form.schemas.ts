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
  formHintSchema,
  formWidthSchema,
  formWindowWidthSchema,
  type FormDecor,
} from '../forms/form-layout.js';
import { FOLDER_TREE_LIMITS, folderTreeNodeIdSchema } from './folder-tree.schemas.js';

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

/** Вариант отображения узла справочника (`list_values`) в форме создания проекта (#468). */
export const folderNodeDisplaySchema = z.enum(['chips', 'short_chips', 'select']);
export type FolderNodeDisplay = z.infer<typeof folderNodeDisplaySchema>;

/** Поле конкретного узла дерева папок типа проекта в форме создания (#468, ADR-0065 п.3):
 *  настройщик раскладывает узлы дерева по страницам и колонкам как обычные поля формы. */
export const projectFolderNodeElementSchema = z
  .object({
    kind: z.literal('folder_node'),
    treeNodeId: folderTreeNodeIdSchema,
    label: z.string().trim().min(1).max(80).nullable().optional(),
    hint: formHintSchema.optional(),
    width: formWidthSchema.optional(),
    display: folderNodeDisplaySchema.optional(),
  })
  .strict();
export type ProjectFolderNodeElement = z.infer<typeof projectFolderNodeElementSchema>;

/** Блок «Дерево структуры» в форме создания проекта (#468):
 *  показывает итоговое дерево папок с точечной правкой веток перед созданием. */
export const projectFolderTreePreviewElementSchema = z
  .object({
    kind: z.literal('folder_tree_preview'),
    id: formDecorIdSchema,
    label: z.string().trim().min(1).max(80).nullable().optional(),
    hint: formHintSchema.optional(),
  })
  .strict();
export type ProjectFolderTreePreviewElement = z.infer<typeof projectFolderTreePreviewElementSchema>;

/** Блок «Стартовые работы» в форме создания проекта (#38 п.16):
 *  позволяет назначить исполнителей и сроки для работ, создаваемых сразу при старте. */
export const projectStarterWorksElementSchema = z
  .object({
    kind: z.literal('starter_works'),
    id: formDecorIdSchema,
    label: z.string().trim().min(1).max(80).nullable().optional(),
    hint: formHintSchema.optional(),
  })
  .strict();
export type ProjectStarterWorksElement = z.infer<typeof projectStarterWorksElementSchema>;

/** Проверка, что элемент формы проекта является полем узла дерева папок. */
export function isProjectFolderNodeElement(element: unknown): element is ProjectFolderNodeElement {
  return (
    element !== null &&
    typeof element === 'object' &&
    (element as { kind?: unknown }).kind === 'folder_node'
  );
}

/** Проверка, что элемент формы проекта является блоком «Дерево структуры». */
export function isProjectFolderTreePreviewElement(
  element: unknown,
): element is ProjectFolderTreePreviewElement {
  return (
    element !== null &&
    typeof element === 'object' &&
    (element as { kind?: unknown }).kind === 'folder_tree_preview'
  );
}

/** Проверка, что элемент формы проекта является блоком «Стартовые работы». */
export function isProjectStarterWorksElement(
  element: unknown,
): element is ProjectStarterWorksElement {
  return (
    element !== null &&
    typeof element === 'object' &&
    (element as { kind?: unknown }).kind === 'starter_works'
  );
}

/** Проверяет, содержит ли форма проекта хотя бы один элемент структуры (узел дерева, превью дерева или стартовые работы). */
export function isProjectStructureElement(
  element: unknown,
): element is
  ProjectFolderNodeElement | ProjectFolderTreePreviewElement | ProjectStarterWorksElement {
  return (
    isProjectFolderNodeElement(element) ||
    isProjectFolderTreePreviewElement(element) ||
    isProjectStarterWorksElement(element)
  );
}

/** Элемент окна проекта: слот атрибута, оформление, системная строка, узел дерева папок или блок структуры. */
export const projectTypeFormElementSchema = z.union([
  fieldFormSlotSchema,
  formDecorSchema,
  projectSystemElementSchema,
  projectFolderNodeElementSchema,
  projectFolderTreePreviewElementSchema,
  projectStarterWorksElementSchema,
]);
export type ProjectTypeFormElement =
  | FieldFormSlot
  | FormDecor
  | ProjectSystemElement
  | ProjectFolderNodeElement
  | ProjectFolderTreePreviewElement
  | ProjectStarterWorksElement;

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
      .max(
        PROJECT_TYPE_LIMITS.fields +
          FORM_LAYOUT_LIMITS.decor +
          PROJECT_SYSTEM_KEYS.length +
          FOLDER_TREE_LIMITS.nodes +
          2,
      ),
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
    const folderNodeIds = form.fields
      .filter(isProjectFolderNodeElement)
      .map((element) => element.treeNodeId);
    if (folderNodeIds.length > FOLDER_TREE_LIMITS.nodes) {
      ctx.addIssue({ code: 'custom', path: ['fields'], message: 'too many folder node elements' });
    }
    if (new Set(folderNodeIds).size !== folderNodeIds.length) {
      ctx.addIssue({ code: 'custom', path: ['fields'], message: 'duplicate folder node element' });
    }
    if (form.fields.filter(isProjectFolderTreePreviewElement).length > 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['fields'],
        message: 'duplicate folder tree preview element',
      });
    }
    if (form.fields.filter(isProjectStarterWorksElement).length > 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['fields'],
        message: 'duplicate starter works element',
      });
    }
  });
export type ProjectTypeForm = z.infer<typeof projectTypeFormSchema>;

/** Умолчание: атрибутов нет. */
export const DEFAULT_PROJECT_TYPE_FORM: ProjectTypeForm = { fields: [] };

/**
 * Восстанавливающее чтение формы при невалидной схеме (например, историческое
 * превышение лимита слотов >30 или единичный битый элемент, #1918): сохраняет
 * все валидные уникальные элементы (включая `required`-слоты), чтобы проверка
 * обязательных полей никогда не отключалась молча сбросом в `{ fields: [] }`.
 */
function recoverProjectTypeForm(raw: unknown): ProjectTypeForm {
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { fields?: unknown }).fields)) {
    return DEFAULT_PROJECT_TYPE_FORM;
  }
  const source = raw as { fields: unknown[]; windowWidth?: unknown };
  const fields: ProjectTypeFormElement[] = [];
  const seenFields = new Set<string>();
  const seenSystem = new Set<string>();
  const seenFolderNodes = new Set<string>();
  const seenDecor = new Set<string>();
  let hasTreePreview = false;
  let hasStarterWorks = false;

  for (const entry of source.fields) {
    const parsedEl = projectTypeFormElementSchema.safeParse(entry);
    if (!parsedEl.success) continue;
    const el = parsedEl.data;
    if (isFieldFormSlot(el)) {
      if (seenFields.has(el.fieldId)) continue;
      seenFields.add(el.fieldId);
      fields.push(el);
    } else if (isProjectSystemElement(el)) {
      if (seenSystem.has(el.key)) continue;
      seenSystem.add(el.key);
      fields.push(el);
    } else if (isProjectFolderNodeElement(el)) {
      if (seenFolderNodes.has(el.treeNodeId)) continue;
      seenFolderNodes.add(el.treeNodeId);
      fields.push(el);
    } else if (isProjectFolderTreePreviewElement(el)) {
      if (hasTreePreview) continue;
      hasTreePreview = true;
      fields.push(el);
    } else if (isProjectStarterWorksElement(el)) {
      if (hasStarterWorks) continue;
      hasStarterWorks = true;
      fields.push(el);
    } else {
      if (seenDecor.has(el.id)) continue;
      seenDecor.add(el.id);
      fields.push(el);
    }
  }

  const parsedWidth = formWindowWidthSchema.safeParse(source.windowWidth);
  return {
    fields,
    ...(parsedWidth.success ? { windowWidth: parsedWidth.data } : {}),
  };
}

/** Толерантное чтение формы типа: при ошибке полной валидации сохраняет валидные поля вместо сброса в `[]` (#1918). */
export function projectTypeFormOf(type: { form?: unknown }): ProjectTypeForm {
  const parsed = projectTypeFormSchema.safeParse(type.form);
  return parsed.success ? parsed.data : recoverProjectTypeForm(type.form);
}

/** Добавляет недостающие системные строки формы проекта в конец, сохраняя ширину окна. */
export function withProjectSystemElements(form: ProjectTypeForm): ProjectTypeForm {
  const present = new Set(form.fields.filter(isProjectSystemElement).map((element) => element.key));
  const missing = PROJECT_SYSTEM_KEYS.filter((key) => !present.has(key)).map(
    (key): ProjectSystemElement => ({ kind: 'system', key }),
  );
  return missing.length === 0 ? form : { ...form, fields: [...form.fields, ...missing] };
}

/** Эффективная форма типа: только живые определения атрибутов, живые узлы дерева (если дерево передано), декор и системные строки. */
export function effectiveProjectTypeForm(
  type: { form?: unknown; folderTree?: readonly { id: string }[] | null },
  definitions: readonly { id: string }[],
): ProjectTypeForm {
  const form = projectTypeFormOf(type);
  const known = new Set(definitions.map((definition) => definition.id));
  const knownTreeIds =
    type.folderTree !== undefined ? new Set((type.folderTree ?? []).map((node) => node.id)) : null;
  return withProjectSystemElements({
    ...form,
    fields: form.fields.filter((element) => {
      if (isFieldFormSlot(element)) return known.has(element.fieldId);
      if (isProjectFolderNodeElement(element) && knownTreeIds !== null) {
        return knownTreeIds.has(element.treeNodeId);
      }
      return true;
    }),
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
