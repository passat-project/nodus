import { z } from 'zod';

import { formulaNodeSchema } from '../custom-fields/formula.js';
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
export const taskTemplateAssigneeSchema = z.discriminatedUnion('kind', [
  /** Исполнитель — из исходной записи / поля / роли (как у шагов #634). */
  z.object({ kind: z.literal('people'), people: stepPeopleSchema }),
  /** Нажавший выбирает исполнителя в окне кнопки. */
  z.object({ kind: z.literal('window') }),
  /** Отмеченное значение (режим «по каждому», значения — сотрудники). */
  z.object({ kind: z.literal('picked') }),
]);
export type TaskTemplateAssignee = z.infer<typeof taskTemplateAssigneeSchema>;

export const taskTemplateBodySchema = z.object({
  name: z.string().trim().min(1).max(80),
  /** Название создаваемой задачи — формула с подстановками. */
  title: formulaNodeSchema,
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
export const updateTaskTemplateBodySchema = taskTemplateBodySchema.partial().strict();
export type CreateTaskTemplateBody = z.infer<typeof createTaskTemplateBodySchema>;
export type UpdateTaskTemplateBody = z.infer<typeof updateTaskTemplateBodySchema>;

/** Происхождение созданной задачи (#436): из какой записи, какой кнопкой
 *  или правилом, за какое отмеченное значение. Хранится отдельно от
 *  `tasks.source` (там дедуп «В задачу» из чата). */
export const recordOriginSchema = z.object({
  sourceKind: z.enum(['task', 'letter', 'project', 'node']),
  sourceId: z.uuid(),
  ownerKind: z.enum(['button', 'rule']),
  ownerId: z.string().min(1),
  ownerName: z.string(),
  stepId: z.string().min(1).max(64),
  valueKey: z.string().max(200).nullable(),
});
export type RecordOrigin = z.infer<typeof recordOriginSchema>;
