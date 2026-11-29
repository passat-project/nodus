import { Inject, Injectable } from '@nestjs/common';
import type { StepInputDescriptor, StepPickOption, WorkflowStep } from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import type { WorkflowActor } from '../../../../core/ports/workflow-entity.port.js';
import {
  WORKFLOW_TASK_CREATOR,
  type WorkflowTaskCreator,
} from '../../../../core/ports/workflow-step-target.port.js';
import type { ConditionRecordData } from '../../../custom-fields/ports/condition-records.port.js';
import type { ProjectActor } from '../../../projects/ports/project-reader.port.js';
import { TASK_REF_READER, type TaskRefReader } from '../../../tasks/ports/task-ref-reader.port.js';
import type {
  WorkflowButtons,
  WorkflowStepInputsReader,
} from '../../ports/workflow-step-inputs.port.js';
import { TaskTemplatesRepository } from '../../templates/task-templates.repository.js';
import { ConditionEvaluator } from '../conditions/evaluator.service.js';
import { WorkflowEntityRegistry } from '../engine/entity-adapter.registry.js';
import { WorkflowRepository } from '../workflow.repository.js';
import { StepPickOptions } from './step-pick-options.service.js';

type CreateTasksStep = Extract<WorkflowStep, { kind: 'create_tasks' }>;

/**
 * Окно дозаполнения шагов создания задач (#436): сервер собирает по шагам
 * кнопки, что спросить у нажавшего — какие значения отметить, кого назначить
 * исполнителем, в какую папку положить задачу. Клиенту шаги не уходят, только
 * вопросы окна; спрашиваются только шаги верхнего уровня (вложенные в «для
 * каждой записи» не задаются: их запись цикла выбирает настройка).
 */
@Injectable()
export class StepInputs implements WorkflowStepInputsReader {
  constructor(
    private readonly conditions: ConditionEvaluator,
    private readonly workflows: WorkflowRepository,
    private readonly adapters: WorkflowEntityRegistry,
    private readonly templates: TaskTemplatesRepository,
    private readonly picks: StepPickOptions,
    @Inject(WORKFLOW_TASK_CREATOR) private readonly creator: WorkflowTaskCreator,
    @Inject(TASK_REF_READER) private readonly tasks: TaskRefReader,
  ) {}

  /** Дописать `stepInputs` кнопкам записи: маршрут типа записи читается
   *  здесь же (шаги — настройка «Процессов», не DTO движка). */
  async decorate(
    tx: TransactionClient,
    entity: { kind: 'task' | 'letter'; id: string },
    actor: WorkflowActor,
    buttons: WorkflowButtons,
  ): Promise<WorkflowButtons> {
    if (buttons.transitions.length === 0 && buttons.actions.length === 0) return buttons;
    const subject = await this.adapters.get(entity.kind).subject(tx, entity.id, actor);
    const source = await this.sourceOf(tx, entity, actor);
    if (!source) return buttons;
    const loaded = await this.workflows.load(subject.workflowId, tx);
    const stepsById = new Map<string, readonly WorkflowStep[]>([
      ...loaded.transitions.map((transition) => [transition.id, transition.rules.steps] as const),
      ...loaded.actions.map((action) => [action.id, action.rules.steps] as const),
    ]);
    return {
      transitions: await Promise.all(
        buttons.transitions.map(async (button) => {
          const stepInputs = await this.stepInputsFor(
            tx,
            stepsById.get(button.id) ?? [],
            source,
            actor,
          );
          return stepInputs.length > 0 ? { ...button, stepInputs } : button;
        }),
      ),
      actions: await Promise.all(
        buttons.actions.map(async (action) => {
          const stepInputs = await this.stepInputsFor(
            tx,
            stepsById.get(action.id) ?? [],
            source,
            actor,
          );
          return stepInputs.length > 0 ? { ...action, stepInputs } : action;
        }),
      ),
    };
  }

  /** Исходная запись кнопки (папка, проект, родитель) — та же выборка `self`,
   *  что у исполнителя шагов. */
  private async sourceOf(
    tx: TransactionClient,
    entity: { kind: 'task' | 'letter'; id: string },
    actor: ProjectActor,
  ): Promise<ConditionRecordData | null> {
    const runtime = await this.conditions.runtime(tx, entity, actor);
    const [source] = (await runtime.matching({ subject: { kind: 'self' }, where: [] })).records;
    return source ?? null;
  }

  /** Дескрипторы шагов создания задач: шаг без вопросов не попадает,
   *  шаблон удалён/архивный — шаг пропускается (его отказ скажет нажатие). */
  private async stepInputsFor(
    tx: TransactionClient,
    steps: readonly WorkflowStep[],
    source: ConditionRecordData,
    actor: ProjectActor,
  ): Promise<StepInputDescriptor[]> {
    const descriptors: StepInputDescriptor[] = [];
    for (const step of steps) {
      if (step.kind !== 'create_tasks') continue;
      const template = step.templateId ? await this.templates.findById(step.templateId, tx) : null;
      if (!template || template.archivedAt !== null) continue;
      const picks =
        step.mode.kind === 'per_value' ? await this.picksOf(tx, step, source, actor) : null;
      const assignee = template.assignee?.kind === 'window';
      // Папку выбирают только в проекте: у записи без проекта папок нет, и
      // дерево окну показать нечего — шаг откажет на нажатии понятной
      // причиной (публикация проекта не знает).
      const folder = step.place.kind === 'window_folder' && source.projectId !== null;
      if (picks === null && !assignee && !folder) continue;
      descriptors.push({
        stepId: step.id,
        templateName: template.name,
        picks,
        assignee,
        folder,
        projectId: source.projectId,
      });
    }
    return descriptors;
  }

  /** Варианты галочек с отметкой «уже выдано»: у шага с защитой от повтора
   *  выданное значение помечается незакрытой задачей (её имя — только если
   *  нажавший её видит). */
  private async picksOf(
    tx: TransactionClient,
    step: CreateTasksStep,
    source: ConditionRecordData,
    actor: ProjectActor,
  ): Promise<StepPickOption[]> {
    if (step.mode.kind !== 'per_value') return [];
    const options = await this.picks.options(tx, source, step.mode.source, actor);
    if (!step.untilClosed) return options.map((option) => ({ ...option, issued: null }));
    const issued = await this.issuedOf(tx, source, step.id, actor);
    return options.map((option) => ({ ...option, issued: issued.get(option.value) ?? null }));
  }

  /** Незакрытые задачи, созданные этим шагом из этой записи, по значениям:
   *  `valueKey` → задача (невидимая нажавшему — без id и имени). */
  private async issuedOf(
    tx: TransactionClient,
    source: ConditionRecordData,
    stepId: string,
    actor: ProjectActor,
  ): Promise<ReadonlyMap<string, StepPickOption['issued']>> {
    const origins = await this.creator.openOrigins(
      tx,
      { kind: source.kind, id: source.id },
      stepId,
    );
    const byValue = new Map(
      origins.flatMap((origin) =>
        origin.valueKey === null ? [] : [[origin.valueKey, origin] as const],
      ),
    );
    if (byValue.size === 0) return new Map();
    const visible = await this.tasks.visibleForMany(
      [...byValue.values()].map((origin) => origin.taskId),
      actor,
    );
    return new Map(
      [...byValue].map(([valueKey, origin]) => [
        valueKey,
        visible.has(origin.taskId)
          ? { taskId: origin.taskId, name: origin.name }
          : { taskId: null, name: null },
      ]),
    );
  }
}
