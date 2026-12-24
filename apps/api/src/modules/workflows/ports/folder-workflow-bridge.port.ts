import type { InjectionToken } from '@nestjs/common';
import type {
  ConditionPredicate,
  CustomFieldDefinition,
  FolderActionCondition,
  FolderActionValidator,
  ProjectRole,
  StepInputDescriptor,
  TransitionBlockReason,
  TransitionFormInput,
  WorkflowStep,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { WorkflowActor } from '../../../core/ports/workflow-entity.port.js';

/**
 * Мост-порт «Процессов» для умных папок (#865, ADR-0042, I3/I6):
 * - Единая оценка предикатов общей выборки (`predicatePasses` из `#635`) для
 *   показателей папки — без дублирования языка условий.
 * - Оценка условий показа (`conditions`), проверок (`validators`) и политики
 *   обхода (`override`) для действий папки на хосте `{ kind: 'node', id }`.
 * - Сбор `stepInputs` и исполнение шагов каталога (`StepRunner`) для папки.
 */
export const FOLDER_WORKFLOW_BRIDGE: InjectionToken = 'FOLDER_WORKFLOW_BRIDGE';

/** Строка для оценки предикатов общей выборки (задача или строка реестра). */
export interface FolderPredicateRow {
  kind: 'task' | 'registry_row';
  id: string;
  name: string;
  typeId: string | null;
  stageId: string | null;
  values: Readonly<Record<string, unknown>>;
}

/** Минимальный индекс стадий для оценки предикатов. */
export interface FolderStageInfo {
  systemState: string;
  outcome: string | null;
  resultIssued: boolean;
}

export interface FolderStageIndex {
  stages: ReadonlyMap<string, ReadonlyMap<string, FolderStageInfo>>;
}

export type FolderFieldDefs = ReadonlyMap<
  string,
  Pick<CustomFieldDefinition, 'id' | 'type' | 'settings'>
>;

/** Результат проверки условий и валидаторов действия папки. */
export interface FolderActionEvalResult {
  visible: boolean;
  blockedBy: TransitionBlockReason[];
  canOverride: boolean;
  overrideForbidden: boolean;
}

export interface FolderWorkflowBridge {
  /** Единый матчер предикатов общей выборки (#635). */
  predicatePasses(
    row: FolderPredicateRow,
    predicate: ConditionPredicate,
    stageIndex: FolderStageIndex,
    defs: FolderFieldDefs,
  ): boolean;

  /** Проверить условия показа и валидаторы действия папки для актора. */
  evaluateActionRules(
    tx: TransactionClient,
    nodeId: string,
    actor: WorkflowActor,
    projectRoles: ReadonlySet<ProjectRole>,
    canOverrideGates: boolean,
    rules: {
      conditions: readonly FolderActionCondition[];
      validators: readonly FolderActionValidator[];
    },
  ): Promise<FolderActionEvalResult>;

  /** Проверить только условия показа (`conditions`) действия папки ДО записи полей окна. */
  evaluateActionConditions?(
    tx: TransactionClient,
    nodeId: string,
    actor: WorkflowActor,
    conditions: readonly FolderActionCondition[],
  ): Promise<boolean>;

  /** Проверить только валидаторы (`validators`) действия папки ПОСЛЕ записи полей окна в той же tx. */
  evaluateActionValidators?(
    tx: TransactionClient,
    nodeId: string,
    actor: WorkflowActor,
    projectRoles: ReadonlySet<ProjectRole>,
    canOverrideGates: boolean,
    validators: readonly FolderActionValidator[],
  ): Promise<Omit<FolderActionEvalResult, 'visible'>>;

  /** Собрать дескрипторы окна дозаполнения шагов создания задач на папке. */
  stepInputsForNode(
    tx: TransactionClient,
    nodeId: string,
    actor: WorkflowActor,
    steps: readonly WorkflowStep[],
  ): Promise<StepInputDescriptor[]>;

  /** Исполнить шаги действия папки в транзакции и вернуть id созданных задач. */
  runNodeActionSteps(
    tx: TransactionClient,
    nodeId: string,
    actor: WorkflowActor,
    owner: { id: string; name: string },
    steps: readonly WorkflowStep[],
    inputs?: TransitionFormInput['steps'],
  ): Promise<{ createdTaskIds: string[] }>;
}
