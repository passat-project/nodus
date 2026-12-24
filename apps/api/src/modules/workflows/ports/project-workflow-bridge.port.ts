import type { InjectionToken } from '@nestjs/common';
import type {
  ProjectStage,
  StageColor,
  StageOutcome,
  TaskSystemState,
  WorkflowDetail,
  WorkflowDocument,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';

/**
 * Порт управления маршрутами проектов (`PROJECT_WORKFLOW_BRIDGE`, #856, #38, ADR-0012):
 * связывает модуль `projects` с таблицами `workflows` без прямых межмодульных
 * запросов (I3). Создаёт и копирует маршруты (как типа, так и экземпляра проекта),
 * читает/сохраняет экземплярный маршрут проекта, ведёт журнал запусков схемы
 * в `workflow_rule_runs` и строит каталог стадий с учётом `sourceStageId`.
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

/** Результат копирования маршрута проекта (с картами перенумерации id для `schemeJson`). */
export interface CopiedProjectWorkflow {
  workflowId: string;
  initialStageId: string;
  stageIdMap: Map<string, string>;
  transitionIdMap: Map<string, string>;
  actionIdMap: Map<string, string>;
}

/** Опции копирования маршрута (для экземпляра проекта — `ownerId` и `trackSourceStages`). */
export interface CopyProjectWorkflowOptions {
  ownerId?: string;
  trackSourceStages?: boolean;
}

/** Запись журнала запуска связи схемы проекта в `workflow_rule_runs` (#38 п.19). */
export interface SchemeRuleRunWrite {
  workflowId: string;
  ruleId: string;
  ruleName: string;
  recordKind: 'project' | 'node' | 'task';
  recordId: string;
  eventId: string;
  status: 'succeeded' | 'skipped' | 'failed';
  reason?: string | null;
  error?: string | null;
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
    opts?: CopyProjectWorkflowOptions,
  ): Promise<CopiedProjectWorkflow>;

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
   * сортировки `GET /projects?sortBy=stage`.
   */
  stagesCatalog(
    projectTypes: readonly ProjectTypeWorkflowRef[],
    tx?: TransactionClient,
  ): Promise<ProjectStage[]>;

  /** Расширяет список `stageIds` типов проектов id всех экземплярных стадий с таким `sourceStageId` (#38). */
  expandStageIdsBySource?(stageIds: readonly string[], tx?: TransactionClient): Promise<string[]>;

  /** Упорядоченный список id стадий (типов + их экземплярных копий) для `sortBy=stage` (#38). */
  orderedStageIdsWithCopies?(
    projectTypes: readonly ProjectTypeWorkflowRef[],
    tx?: TransactionClient,
  ): Promise<string[]>;

  /** Читает полный `WorkflowDetail` экземплярного маршрута проекта (#38 п.15). */
  getProjectInstanceWorkflow?(
    workflowId: string,
    maskOverride: boolean,
    tx?: TransactionClient,
  ): Promise<WorkflowDetail | null>;

  /** Сохраняет обновлённый документ экземплярного `Workflow` проекта (#38 п.15). */
  saveProjectInstanceWorkflow?(
    tx: TransactionClient,
    workflowId: string,
    doc: WorkflowDocument,
    actor: ProjectActor,
    opts: {
      projectId: string;
      baseVersion: number;
      passedStageIds: readonly string[];
      currentStageId: string;
      canManageProject?: boolean;
    },
  ): Promise<{
    version: number;
    stageIdMap: Map<string, string>;
    transitionIdMap: Map<string, string>;
    actionIdMap: Map<string, string>;
  }>;

  /**
   * Проверяет `baseVersion` (optimistic concurrency, `409 WORKFLOW_VERSION_CONFLICT`)
   * и инкрементирует `workflows.version` при сохранении схемы проекта без изменения документа маршрута.
   */
  bumpProjectInstanceWorkflowVersion?(
    tx: TransactionClient,
    workflowId: string,
    projectId: string,
    baseVersion?: number,
  ): Promise<number>;

  /** Пройденные статусы идущего проекта из `transition_records` (#38 п.15). */
  passedStageIdsOfProject?(
    tx: TransactionClient,
    projectId: string,
    currentStageId: string,
  ): Promise<string[]>;

  /** Сработавшие `edgeId` схемы проекта из журнала `workflow_rule_runs` (#38 п.15, п.19). */
  firedSchemeEdgeIds?(workflowId: string, tx?: TransactionClient): Promise<string[]>;

  /** Сработавшие пары `${edgeId}:${recordId}` триггеров `field_changed` из `workflow_rule_runs` (#38). */
  firedSchemeEdgeRecordKeys?(workflowId: string, tx?: TransactionClient): Promise<string[]>;

  /** Проверяет, срабатывала ли уже связь схемы для данной пары (дедуп в `workflow_rule_runs`). */
  hasSchemeRuleRun?(
    workflowId: string,
    ruleId: string,
    eventKey: string,
    tx?: TransactionClient,
  ): Promise<boolean>;

  /** Записывает результат запуска связи схемы в общий журнал `workflow_rule_runs` (#38 п.19). */
  recordSchemeRuleRun?(tx: TransactionClient, run: SchemeRuleRunWrite): Promise<boolean>;
}
