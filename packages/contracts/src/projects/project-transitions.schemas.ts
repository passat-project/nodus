import { z } from 'zod';

import { workflowActionSchema } from '../workflows/workflow-action.schemas.js';
import { workflowTransitionSchema } from '../workflows/workflow.schemas.js';
import { projectDetailSchema } from './project.schemas.js';

export {
  projectArchivedFilterSchema,
  projectSortDirSchema,
  projectSortFieldSchema,
  projectStageSchema,
  projectStagesQuerySchema,
  type ProjectArchivedFilter,
  type ProjectSortDir,
  type ProjectSortField,
  type ProjectStage,
  type ProjectStagesQuery,
} from './project-stage.schemas.js';

/**
 * Переходы и действия маршрута проекта (#856): кнопки движка «Процессы»
 * (`WorkflowTransition` и `WorkflowAction`) и атомарный ответ на нажатие —
 * обновлённая карточка проекта плюс новые списки доступных переходов и действий
 * за один HTTP-ход (без повторного GET на клиенте).
 */

/** Ответ `GET /projects/:id/transitions` — доступные переходы проекта. */
export const projectTransitionsResponseSchema = z.array(workflowTransitionSchema);
export type ProjectTransitionsResponse = z.infer<typeof projectTransitionsResponseSchema>;

/** Ответ `GET /projects/:id/actions` — доступные действия без смены статуса. */
export const projectActionsResponseSchema = z.array(workflowActionSchema);
export type ProjectActionsResponse = z.infer<typeof projectActionsResponseSchema>;

/** Ответ `POST /projects/:id/transitions/:transitionId` (#856). */
export const executeProjectTransitionResultSchema = z.object({
  project: projectDetailSchema,
  transitions: projectTransitionsResponseSchema,
  actions: projectActionsResponseSchema,
});
export type ExecuteProjectTransitionResult = z.infer<typeof executeProjectTransitionResultSchema>;

/** Ответ `POST /projects/:id/actions/:actionId` (#856). */
export const executeProjectActionResultSchema = z.object({
  project: projectDetailSchema,
  transitions: projectTransitionsResponseSchema,
  actions: projectActionsResponseSchema,
});
export type ExecuteProjectActionResult = z.infer<typeof executeProjectActionResultSchema>;
