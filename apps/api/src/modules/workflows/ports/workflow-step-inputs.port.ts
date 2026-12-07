import type { InjectionToken } from '@nestjs/common';
import type { WorkflowAction, WorkflowTransition } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { WorkflowActor } from '../../../core/ports/workflow-entity.port.js';

/**
 * Read-порт «что спросить у нажавшего» для кнопок карточки (#436,
 * ADR-0012): модуль-владелец (задачи, корреспонденция) отдаёт серверу свои
 * готовые кнопки, а «Процессы» дописывают окно дозаполнения шагов создания
 * задач — дескрипторы знают шаблоны и правила маршрута, поэтому живут здесь.
 * Клиенту шаги не уходят: только вопросы окна (`stepInputs`).
 */
export const WORKFLOW_STEP_INPUTS: InjectionToken = 'WORKFLOW_STEP_INPUTS';

/** Кнопки карточки, которые дополняются окном дозаполнения. */
export interface WorkflowButtons {
  transitions: WorkflowTransition[];
  actions: WorkflowAction[];
}

export interface WorkflowStepInputsReader {
  /** Дописать `stepInputs` в кнопки записи (только там, где есть вопросы).
   *  Возвращаются те же кнопки в том же порядке. */
  decorate(
    tx: TransactionClient,
    entity: { kind: 'task' | 'letter' | 'project'; id: string },
    actor: WorkflowActor,
    buttons: WorkflowButtons,
  ): Promise<WorkflowButtons>;
}
