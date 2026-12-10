import type { InjectionToken } from '@nestjs/common';
import type { StepInputDescriptor, TransitionFormInput } from '@nodus/contracts';

import type { TransactionClient } from '../database/transaction-runner.js';

/** Источник кнопки для связей «по кнопке» схемы проекта (#38 п.8). */
export type SchemeButtonTrigger =
  | { kind: 'task_transition'; taskId: string; transitionId: string }
  | { kind: 'task_action'; taskId: string; actionId: string }
  | { kind: 'project_transition'; projectId: string; transitionId: string }
  | { kind: 'project_action'; projectId: string; actionId: string }
  | { kind: 'folder_action'; projectId: string; nodeId: string; actionId: string };

/**
 * Порт связей «по кнопке» схемы проекта (`PROJECT_SCHEME_BUTTONS`, ADR-0012, #38 п.8):
 * связывает модуль `workflows` (окно `StepInputs.decorate` и исполнение кнопки в
 * `WorkflowEngine`) с движком схемы проекта в модуле `projects` без кросс-модульных
 * импортов таблиц (I3).
 */
export interface ProjectSchemeButtonsPort {
  /** Возвращает дополнительные `StepInputDescriptor[]` для окна кнопки по связям `mode='by_button'`. */
  inputsForButton(
    tx: TransactionClient,
    trigger: SchemeButtonTrigger,
    actor: { id: string; permissions: readonly string[] },
  ): Promise<StepInputDescriptor[]>;

  /** Исполняет связи `mode='by_button'` в транзакции нажатия кнопки (после собственных шагов кнопки). */
  executeForButton(
    tx: TransactionClient,
    trigger: SchemeButtonTrigger,
    actor: { id: string; permissions: readonly string[] },
    stepInputs?: TransitionFormInput['steps'],
  ): Promise<string[]>;
}

export const PROJECT_SCHEME_BUTTONS: InjectionToken = 'PROJECT_SCHEME_BUTTONS';
