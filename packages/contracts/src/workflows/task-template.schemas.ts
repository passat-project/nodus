import { z } from 'zod';

import { customFieldValuesInputSchema } from '../custom-fields/custom-field-values.js';
import { formulaNodeSchema } from '../custom-fields/formula.js';
import { attributeFormSchema } from '../forms/attribute-form.js';
import { creationFormSchema } from './creation-form.js';
import { stepTaskInputSchema } from './transition-form.schemas.js';
import {
  stepFieldWriteSchema,
  stepPeopleSchema,
  stepValueSchema,
  STEP_LIMITS,
} from './workflow-steps.schemas.js';

/**
 * Шаблон задачи у типа (#436, ADR-0037 п.6): что заполнить в задаче, которую
 * создаёт шаг «Создать задачи по шаблону». Живёт в настройке типа задачи
 * (раздел «Шаблоны»), один шаблон используют несколько кнопок и веток.
 * Ничего о предметной области: тип, название, поля, исполнитель, срок.
 * Формулы считаются по исходной записи (#632); в режиме «по задаче на
 * каждое отмеченное» доступна подстановка отмеченного значения.
 */
/**
 * Исполнитель — свойство КАЖДОЙ создаваемой задачи, а не шага: в режиме «по
 * задаче на каждое отмеченное» у каждой задачи свой исполнитель (задание АР —
 * руководителю АР, задание КЖ — руководителю КЖ). Правило даёт исполнителя
 * по умолчанию для каждой задачи; `editable` — нажавший видит его в окне
 * рядом с каждой галочкой и может заменить. Нет исполнителя по правилу
 * (уволен, пустая роль, у подразделения нет руководителя) → в окне поле
 * пустое и обязательное; без окна (правило, вложенный шаг) — отказ шага
 * `people_empty`, а не молчаливая подстановка нажавшего.
 */
export const taskTemplateAssigneeSchema = z.discriminatedUnion('kind', [
  /** Из исходной записи / её поля / роли (как у шагов #634) — один и тот же
   *  человек для всех задач шага: осознанный выбор настройщика. */
  z.object({ kind: z.literal('people'), people: stepPeopleSchema, editable: z.boolean() }),
  /** Отмеченный сотрудник (галочки — сотрудники). */
  z.object({ kind: z.literal('picked'), editable: z.boolean() }),
  /** Руководитель отмеченного подразделения (галочки — подразделения). */
  z.object({ kind: z.literal('picked_head'), editable: z.boolean() }),
  /** Без правила: нажавший выбирает в окне — для каждой задачи своего. */
  z.object({ kind: z.literal('ask') }),
]);
export type TaskTemplateAssignee = z.infer<typeof taskTemplateAssigneeSchema>;

export const taskTemplateBodySchema = z.object({
  name: z.string().trim().min(1).max(80),
  /** Название создаваемой задачи — формула с подстановками. */
  title: formulaNodeSchema,
  /** Описание создаваемой задачи — текст/формула того же вида, что название
   *  (#463): считается по исходной записи и обрезается до 5000; null — без
   *  описания. */
  description: formulaNodeSchema.nullable().optional(),
  fields: z.array(stepFieldWriteSchema).max(STEP_LIMITS.writes).default([]),
  assignee: taskTemplateAssigneeSchema.nullable().default(null),
  deadline: stepValueSchema.nullable().default(null),
});
export type TaskTemplateBody = z.infer<typeof taskTemplateBodySchema>;

export const taskTemplateSchema = taskTemplateBodySchema.extend({
  id: z.uuid(),
  typeId: z.uuid(),
  sortOrder: z.number().int(),
  archivedAt: z.iso.datetime().nullable(),
});
export type TaskTemplate = z.infer<typeof taskTemplateSchema>;

export const createTaskTemplateBodySchema = taskTemplateBodySchema.strict();
/** Схема частичного PATCH шаблона задачи: без `.default()`, чтобы Zod 4 не
 *  затирал неприсланные `fields`/`assignee`/`deadline` пустыми значениями. */
export const updateTaskTemplateBodySchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    title: formulaNodeSchema.optional(),
    description: formulaNodeSchema.nullable().optional(),
    fields: z.array(stepFieldWriteSchema).max(STEP_LIMITS.writes).optional(),
    assignee: taskTemplateAssigneeSchema.nullable().optional(),
    deadline: stepValueSchema.nullable().optional(),
  })
  .strict();
export type CreateTaskTemplateBody = z.infer<typeof createTaskTemplateBodySchema>;
export type UpdateTaskTemplateBody = z.infer<typeof updateTaskTemplateBodySchema>;

/** Происхождение созданной задачи (#436): из какой записи, какой кнопкой
 *  или правилом, за какое отмеченное значение. Хранится отдельно от
 *  `tasks.source` (там дедуп «В задачу» из чата). */
export const recordOriginSchema = z.object({
  sourceKind: z.enum(['task', 'letter', 'project', 'node', 'registry_row']),
  sourceId: z.uuid(),
  ownerKind: z.enum(['button', 'rule', 'scheme']),
  ownerId: z.string().min(1),
  ownerName: z.string(),
  stepId: z.string().min(1).max(64),
  valueKey: z.string().max(200).nullable(),
});
export type RecordOrigin = z.infer<typeof recordOriginSchema>;

/** Отмечаемое значение окна дозаполнения (#436): «уже выдано» — незакрытая
 *  задача, созданная этим шагом за это значение (имя — только если её
 *  видит нажавший). */
/** Исполнитель по умолчанию одной создаваемой задачи — для окна. */
export const stepDefaultAssigneeSchema = z.object({ id: z.uuid(), name: z.string() }).nullable();

export const stepPickOptionSchema = z.object({
  value: z.string().min(1).max(200),
  label: z.string(),
  /** Исполнитель этой задачи по правилу шаблона/роли (null — правило пусто): окно подставляет его. */
  assignee: stepDefaultAssigneeSchema,
  issued: z.object({ taskId: z.uuid().nullable(), name: z.string().nullable() }).nullable(),
  /** Отмечено ли по умолчанию в окне связи «по кнопке» (#38 п.4, #638). */
  defaultChecked: z.boolean().optional(),
  /** Подпись группы/родителя в окне (например, имя родительской папки). */
  groupLabel: z.string().nullable().optional(),
});
export type StepPickOption = z.infer<typeof stepPickOptionSchema>;

/** Что спросить у нажавшего для шага «Создать задачи по шаблону» (#436):
 *  сервер собирает по шагам кнопки, окно показывает блок «Следующая задача». */
export const stepInputDescriptorSchema = z.object({
  stepId: z.string().min(1).max(64),
  templateName: z.string(),
  picks: z.array(stepPickOptionSchema).nullable(),
  /** Исполнитель в окне: `null` — не спрашивать (правило без замены);
   *  `editable` — по умолчанию из правила, можно заменить; `required` —
   *  выбрать обязательно. В режиме «по каждому» — у каждой галочки свой. */
  assignee: z.enum(['editable', 'required']).nullable(),
  /** Исполнитель по умолчанию одиночной задачи (режим «одна задача»). */
  defaultAssignee: stepDefaultAssigneeSchema,
  folder: z.boolean(),
  /** Проект исходной записи — дерево папок для выбора «папки из окна». */
  projectId: z.uuid().nullable(),
  /** Галочки — сотрудники, которых нажавший выбирает сам (#463, источник
   *  `employees`): окно показывает выбор людей вместо готового списка;
   *  `picks` при этом пуст. */
  pickPeople: z.boolean(),
  /** Строки поручений в окне (#463, режим `rows`): название, исполнитель,
   *  срок на строку; `rowDefaults` — значения шаблона для новой строки. */
  rows: z.boolean(),
  rowDefaults: z.object({ deadline: z.iso.datetime().nullable() }).nullable(),
  /** Форма создания типа шаблона в окне (#463, шаг с `form: true`): форма
   *  типа и значения шаблона по умолчанию, посчитанные по записи-источнику. */
  form: z
    .object({
      typeId: z.uuid(),
      creation: creationFormSchema,
      defaults: stepTaskInputSchema,
    })
    .nullable(),
  /** Форма добавления строки реестра в окне нажатия (`add_registry_row` с `form: true`, #557). */
  registryForm: z
    .object({
      registryId: z.uuid(),
      registryName: z.string(),
      form: attributeFormSchema,
      lockedFieldIds: z.array(z.uuid()),
      defaults: customFieldValuesInputSchema.optional(),
    })
    .nullable()
    .optional(),
});
export type StepInputDescriptor = z.infer<typeof stepInputDescriptorSchema>;
