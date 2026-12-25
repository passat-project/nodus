import type { AuthUser, TaskDetail, TaskListItem, TaskStage } from '@nodus/contracts';

import {
  buildTempSubtaskItem,
  initialStageFromCache,
  isTempTaskId,
  TEMP_TASK_NUMBER,
  TEMP_TASK_PREFIX,
} from '../../../shared/api/task-subtask-optimistic.js';

/**
 * Временные записи оптимистичных мутаций задач (I4, patterns.md): тонкий
 * реэкспорт единого источника правды `shared/api/task-subtask-optimistic.ts` (#1892),
 * чтобы маркер `temp-<uuid>` и поля темпа не расходились между слоями.
 */

/** Префикс id временной записи (`temp-<uuid>`). */
export const TEMP_PREFIX = TEMP_TASK_PREFIX;

/** Проверка неподтверждённого сервером `temp-` id (действия по нему блокируются). */
export const isTempId = isTempTaskId;

/** Временный номер до ответа сервера (`0`; UI отображает плейсхолдер `…`). */
export const TEMP_NUMBER = TEMP_TASK_NUMBER;

/** Начальная стадия новой задачи по кэшу каталога (backlog первой, иначе минимальный order). */
export function initialStageOf(stages: readonly TaskStage[] | undefined): TaskStage | undefined {
  return initialStageFromCache(stages) ?? undefined;
}

/** Темп подзадачи с явными дефолтами сервера (I4) — делегирует в единый билдер `shared/api`. */
export function buildTempSubtask(
  parent: TaskDetail,
  title: string,
  stages: readonly TaskStage[] | undefined,
  me: AuthUser | null,
): TaskListItem {
  return buildTempSubtaskItem(
    `${TEMP_TASK_PREFIX}${crypto.randomUUID()}`,
    parent,
    title,
    initialStageFromCache(stages),
    me,
  );
}
