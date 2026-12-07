import type { InjectionToken } from '@nestjs/common';
import type { ProjectStage, StageColor, StageOutcome, TaskSystemState } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';

/**
 * Порт управления маршрутами проектов (`PROJECT_WORKFLOW_BRIDGE`, #856, ADR-0012):
 * связывает модуль `projects` с таблицами `workflows` без прямых межмодульных
 * запросов (I3). Создаёт и копирует маршруты при создании типа проекта, отдаёт
 * начальную стадию при создании проекта, гидрирует стадии для DTO и строит
 * общий каталог стадий всех типов проектов для фильтра и серверной сортировки.
 */
export const PROJECT_WORKFLOW_BRIDGE: InjectionToken = 'PROJECT_WORKFLOW_BRIDGE';

/** Сведения о стадии маршрута проекта, возвращаемые из `workflows`. */
export interface ProjectWorkflowStage {
  id: string;
  workflowId: string;
  name: string;
  color: StageColor;
  sortOrder: number;
  systemState: TaskSystemState;
  outcome: StageOutcome | null;
  isInitial: boolean;
}

/** Описание типа проекта, достаточное для сборки каталога стадий. */
export interface ProjectTypeWorkflowRef {
  id: string;
  name: string;
  workflowId: string;
}

export interface ProjectWorkflowBridge {
  /** Создаёт простой опубликованный маршрут `kind = 'project'` («Действует» → «Завершён»). */
  createSimpleProjectWorkflow(
    tx: TransactionClient,
    name: string,
  ): Promise<{ workflowId: string; initialStageId: string }>;

  /** Глубоко копирует живой маршрут проекта (стадии, кнопки, действия, раскладку, правила). */
  copyProjectWorkflow(
    tx: TransactionClient,
    sourceWorkflowId: string,
    name: string,
    actor?: ProjectActor,
  ): Promise<{ workflowId: string; initialStageId: string }>;

  /** Возвращает живую начальную стадию маршрута проекта. */
  initialStageOf(workflowId: string, tx?: TransactionClient): Promise<ProjectWorkflowStage>;

  /** Возвращает стадию по идентификатору (включая архивную); `null`, если не найдена. */
  findStage(stageId: string, tx?: TransactionClient): Promise<ProjectWorkflowStage | null>;

  /** Батч-чтение стадий по списку идентификаторов (включая архивные — для DTO и истории). */
  stagesByIds(
    ids: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, ProjectWorkflowStage>>;

  /**
   * Каталог всех живых стадий переданных типов проектов, отсортированный по
   * `(sortOrder, name)`. Используется в `GET /projects/stages` и для серверной
   * сортировки `GET /projects?sortBy=stage` через `array_position` без SQL-JOIN
   * чужих таблиц (I3).
   */
  stagesCatalog(
    projectTypes: readonly ProjectTypeWorkflowRef[],
    tx?: TransactionClient,
  ): Promise<ProjectStage[]>;
}
