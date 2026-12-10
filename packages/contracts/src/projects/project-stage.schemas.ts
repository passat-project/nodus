import { z } from 'zod';

import {
  stageColorSchema,
  stageOutcomeSchema,
  taskSystemStateSchema,
} from '../workflows/workflow-primitives.schemas.js';

/**
 * Схемы стадий маршрута проекта и параметров выборки журнала проектов (#856):
 * единая грамматика со стадиями задач (`task-board.schemas.ts`), чтобы панель
 * карточки, колонка и серверный фильтр «Статус» опирались на один контракт.
 */

/** Стадия опубликованного маршрута проекта (#856). */
export const projectStageSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  order: z.number().int().min(0),
  systemState: taskSystemStateSchema,
  color: stageColorSchema,
  /** Итог закрытого статуса (`success` / `cancelled` / `rejected`); у открытых отсутствует. */
  outcome: stageOutcomeSchema.nullable().optional(),
  /** Тип проекта — владелец стадии (в каталоге `GET /projects/stages`). */
  typeId: z.uuid().optional(),
  typeName: z.string().min(1).optional(),
  /** Идентификатор исходной стадии типа проекта у копии маршрута проекта (ADR-0065 п.9). */
  sourceStageId: z.uuid().nullable().optional(),
});
export type ProjectStage = z.infer<typeof projectStageSchema>;

/** Query-параметры каталога стадий проектов `GET /projects/stages` (#856). */
export const projectStagesQuerySchema = z.object({
  typeId: z.uuid().optional(),
});
export type ProjectStagesQuery = z.infer<typeof projectStagesQuerySchema>;

/** Поля серверной сортировки списка проектов (#856). */
export const projectSortFieldSchema = z.enum([
  'activity',
  'name',
  'code',
  'stage',
  'endDate',
  'createdAt',
]);
export type ProjectSortField = z.infer<typeof projectSortFieldSchema>;

/** Направление сортировки списка проектов (#856). */
export const projectSortDirSchema = z.enum(['asc', 'desc']);
export type ProjectSortDir = z.infer<typeof projectSortDirSchema>;

/** Фильтр системного архива в журнале проектов (#856): по умолчанию архивные скрыты. */
export const projectArchivedFilterSchema = z.enum(['exclude', 'only', 'all']);
export type ProjectArchivedFilter = z.infer<typeof projectArchivedFilterSchema>;
