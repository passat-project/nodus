import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  effectiveCreationForm,
  type StepInputDescriptor,
  type StepPickOption,
  type StepPeople,
  type StepTaskInput,
  type TaskTemplate,
  type WorkflowStep,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import {
  PROJECT_SCHEME_BUTTONS,
  type ProjectSchemeButtonsPort,
} from '../../../../core/ports/project-scheme-buttons.port.js';
import type { WorkflowActor } from '../../../../core/ports/workflow-entity.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../../core/ports/user-profile.port.js';
import {
  isInteractiveWorkflowStep,
  WORKFLOW_TASK_CREATOR,
  type WorkflowTaskCreator,
} from '../../../../core/ports/workflow-step-target.port.js';
import type { ConditionRecordData } from '../../../custom-fields/ports/condition-records.port.js';
import type { ProjectActor } from '../../../projects/ports/project-reader.port.js';
import { TASK_REF_READER, type TaskRefReader } from '../../../tasks/ports/task-ref-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../ports/process-catalog-reader.port.js';
import {
  REGISTRY_READER,
  type RegistryReader,
} from '../../../registries/ports/registry-reader.port.js';
import type {
  WorkflowButtons,
  WorkflowStepInputsReader,
} from '../../ports/workflow-step-inputs.port.js';
import { TaskTemplatesRepository } from '../../templates/task-templates.repository.js';
import { ConditionEvaluator } from '../conditions/evaluator.service.js';
import { WorkflowEntityRegistry } from '../engine/entity-adapter.registry.js';
import { WorkflowRepository } from '../workflow.repository.js';
import { ResolveCreationService } from '../../types/resolve-creation.service.js';
import { StepPickOptions, type PickOption } from './step-pick-options.service.js';
import { StepRunner } from './step-runner.service.js';
import { WorkflowStepTargetRegistry } from './step-target.registry.js';
import { runnerTemplateValues } from './step-template-values.js';
import {
  assigneeAskOf,
  buildIssuedOriginsMap,
  buildRegistryFormDescriptor,
  resolveAssigneeNames,
  resolveDefaultAssigneesMap,
  schemeButtonInputsFor,
} from './step-inputs.helpers.js';

type CreateTasksStep = Extract<WorkflowStep, { kind: 'create_tasks' }>;

/** Исполнитель по умолчанию одной задачи (`{id, name}`; null — правила нет
 *  или оно пусто) — как у галочки окна. */
type StepDefaultAssignee = StepPickOption['assignee'];

/**
 * Окно дозаполнения шагов создания задач (#436): сервер собирает по шагам
 * кнопки, что спросить у нажавшего — какие значения отметить, кого назначить
 * исполнителем (исполнитель свой у каждой отмеченной задачи), в какую папку
 * положить задачу. Клиенту шаги не уходят, только вопросы окна;
 * спрашиваются только шаги верхнего уровня (вложенные в «для каждой записи»
 * не задаются: их запись цикла выбирает настройка).
 */
@Injectable()
export class StepInputs implements WorkflowStepInputsReader {
  constructor(
    private readonly conditions: ConditionEvaluator,
    private readonly workflows: WorkflowRepository,
    private readonly adapters: WorkflowEntityRegistry,
    private readonly templates: TaskTemplatesRepository,
    private readonly picks: StepPickOptions,
    private readonly targets: WorkflowStepTargetRegistry,
    @Inject(WORKFLOW_TASK_CREATOR) private readonly creator: WorkflowTaskCreator,
    @Inject(TASK_REF_READER) private readonly tasks: TaskRefReader,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    private readonly runner: StepRunner,
    @Optional()
    @Inject(forwardRef(() => REGISTRY_READER))
    private readonly registries?: RegistryReader,
    @Optional() private readonly moduleRef?: ModuleRef,
    @Optional() private readonly resolveCreation?: ResolveCreationService,
  ) {}

  private get schemeButtons(): ProjectSchemeButtonsPort | null {
    try {
      return (
        this.moduleRef?.get<ProjectSchemeButtonsPort>(PROJECT_SCHEME_BUTTONS, { strict: false }) ??
        null
      );
    } catch {
      return null;
    }
  }

  /** Дописать `stepInputs` кнопкам записи: маршрут типа записи читается
   *  здесь же (шаги — настройка «Процессов», не DTO движка). */
  async decorate(
    tx: TransactionClient,
    entity: { kind: 'task' | 'letter' | 'project'; id: string },
    actor: WorkflowActor,
    buttons: WorkflowButtons,
  ): Promise<WorkflowButtons> {
    if (buttons.transitions.length === 0 && buttons.actions.length === 0) return buttons;
    const subject = await this.adapters.get(entity.kind).subject(tx, entity.id, actor);
    const loaded = await this.workflows.load(subject.workflowId, tx);
    const stepsById = new Map<string, readonly WorkflowStep[]>([
      ...loaded.transitions.map((t) => [t.id, t.rules.steps] as const),
      ...loaded.actions.map((a) => [a.id, a.rules.steps] as const),
    ]);
    // Карточки без интерактивных шагов не строят `ConditionEvaluator.runtime` вхолостую (#1109),
    // при этом связи «по кнопке» схемы проекта проверяются всегда.
    const buttonsPort = this.schemeButtons;
    const hasInteractive = [...buttons.transitions, ...buttons.actions].some((item) =>
      (stepsById.get(item.id) ?? []).some(isInteractiveWorkflowStep),
    );
    const source = hasInteractive ? await this.sourceOf(tx, entity, actor) : null;
    const withInputs = async <T extends { id: string }>(
      item: T,
      buttonKind: 'transition' | 'action',
    ) => {
      const [stepInputs, schemeInputs] = await Promise.all([
        source
          ? this.stepInputsFor(tx, stepsById.get(item.id) ?? [], source, actor, entity)
          : Promise.resolve([]),
        schemeButtonInputsFor(buttonsPort, tx, entity, buttonKind, item.id, actor),
      ]);
      const combined = [...stepInputs, ...schemeInputs];
      return combined.length > 0 ? { ...item, stepInputs: combined } : item;
    };
    return {
      transitions: await Promise.all(buttons.transitions.map((t) => withInputs(t, 'transition'))),
      actions: await Promise.all(buttons.actions.map((a) => withInputs(a, 'action'))),
    };
  }

  /** Дескрипторы шагов создания задач и ввода строк реестров для папки (`host.kind === 'node'`, #865, #557). */
  async inputsForHost(
    tx: TransactionClient,
    host: { kind: 'node'; id: string },
    actor: WorkflowActor,
    steps: readonly WorkflowStep[],
  ): Promise<StepInputDescriptor[]> {
    if (!steps.some(isInteractiveWorkflowStep)) return [];
    const source = await this.sourceOf(tx, host, actor);
    if (!source) return [];
    return this.stepInputsFor(tx, steps, source, actor, host);
  }

  /** Исходная запись кнопки (папка, проект, родитель) — та же выборка `self`,
   *  что у исполнителя шагов. */
  private async sourceOf(
    tx: TransactionClient,
    entity: { kind: 'task' | 'letter' | 'project' | 'node'; id: string },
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
    entity: { kind: 'task' | 'letter' | 'project' | 'node'; id: string },
  ): Promise<StepInputDescriptor[]> {
    const descriptors: StepInputDescriptor[] = [];
    for (const step of steps) {
      if (step.kind === 'add_registry_row') {
        const regDesc = await buildRegistryFormDescriptor(
          this.registries,
          step,
          source.projectId,
          tx,
        );
        if (regDesc) descriptors.push(regDesc);
        continue;
      }
      if (step.kind !== 'create_tasks') continue;
      const template = step.templateId ? await this.templates.findById(step.templateId, tx) : null;
      if (!template || template.archivedAt !== null) continue;
      // Исполнитель в окне (#436): `ask` — правила нет, выбрать обязательно;
      // `editable` — правило подставляет, нажавший может заменить; иначе не
      // спрашиваем вовсе (исполнителя задаёт правило).
      const assignee = assigneeAskOf(template.assignee);
      const options =
        step.mode.kind === 'per_value'
          ? await this.picks.options(tx, source, step.mode.source, actor)
          : [];
      // Исполнитель по умолчанию — свой у каждой задачи: ключ — отмеченное
      // значение, у одиночной задачи — `''`.
      const defaults = await this.assigneeDefaults(
        tx,
        template.assignee,
        source,
        step.mode.kind === 'per_value' ? options.map((option) => option.value) : [''],
      );
      const picks =
        step.mode.kind === 'per_value'
          ? await this.picksOf(tx, step, source, actor, options, defaults)
          : null;
      // Галочки-сотрудники (#463): списка у окна нет — нажавший выбирает
      // людей сам, поэтому такой шаг всегда попадает в окно.
      const pickPeople = step.mode.kind === 'per_value' && step.mode.source.kind === 'employees';
      // Строки поручений (#463, «Расписать сразу»): окно спрашивает название,
      // исполнителя и срок на строку — такой шаг всегда попадает в окно.
      // Умолчание новой строки — срок шаблона: тот же расчёт, что на нажатии.
      const rows = step.mode.kind === 'rows';
      const rowDefaults = rows
        ? {
            deadline: (
              await runnerTemplateValues(this.runner, tx, entity, actor, template, step.id)
            ).deadline,
          }
        : null;
      // Папку выбирают только в проекте: у записи без проекта папок нет, и
      // дерево окну показать нечего — шаг откажет на нажатии понятной
      // причиной (публикация проекта не знает).
      const folder = step.place.kind === 'window_folder' && source.projectId !== null;
      // Форма создания типа в окне (#463, с учётом веток старта #1808):
      // только режим «одна задача» — публикация такую настройку без него не пропускает.
      const form =
        step.form === true && step.mode.kind === 'single'
          ? await this.formOf(tx, entity, actor, template, defaults, step, source)
          : null;
      if (picks === null && assignee === null && !folder && !pickPeople && !rows && form === null) {
        continue;
      }
      descriptors.push({
        stepId: step.id,
        templateName: template.name,
        picks,
        assignee,
        defaultAssignee: step.mode.kind === 'single' ? (defaults.get('') ?? null) : null,
        folder,
        projectId: source.projectId,
        pickPeople,
        rows,
        rowDefaults,
        form,
      });
    }
    return descriptors;
  }

  /**
   * Форма создания типа шаблона для окна (#463, #1808): форма типа (с учётом
   * pre-open ветки старта по контексту места и нажавшего) и значения шаблона
   * по записи-источнику — тот же расчёт, что на нажатии (`runnerTemplateValues`),
   * поэтому предзаполнение не разъезжается с созданием. Тип, который шаг создать
   * не может (архивный, чужая категория), форму не показывает: нажатие откажет 404.
   */
  private async formOf(
    tx: TransactionClient,
    entity: { kind: 'task' | 'letter' | 'project' | 'node'; id: string },
    actor: WorkflowActor,
    template: TaskTemplate,
    defaults: ReadonlyMap<string, StepDefaultAssignee>,
    step: CreateTasksStep,
    source: ConditionRecordData,
  ): Promise<StepInputDescriptor['form']> {
    const type = await this.catalog.typeById(template.typeId);
    if (!type || type.archivedAt !== null || type.category !== 'task') return null;
    const values = await runnerTemplateValues(this.runner, tx, entity, actor, template, step.id);
    const assigneeId = defaults.get('')?.id;
    const projectId = entity.kind === 'project' ? entity.id : source.projectId;
    const nodeId =
      step.place.kind === 'same_folder'
        ? entity.kind === 'node'
          ? entity.id
          : source.nodeId
        : step.place.kind === 'ref_field'
          ? typeof source.values[step.place.field.replace(/^cf\./, '')] === 'string'
            ? (source.values[step.place.field.replace(/^cf\./, '')] as string)
            : null
          : null;
    const parentId = step.place.kind === 'subtask' && entity.kind === 'task' ? entity.id : null;
    const creation = this.resolveCreation
      ? await this.resolveCreation.resolveFormForContext(type, {
          actor,
          trustHost: false,
          projectId,
          nodeId,
          parentId,
          tx,
        })
      : effectiveCreationForm(type.creationForm, type.category);
    return {
      typeId: template.typeId,
      creation,
      defaults: {
        title: values.title,
        ...(values.description ? { description: values.description } : {}),
        ...(assigneeId ? { assigneeId } : {}),
        ...(values.deadline ? { deadline: values.deadline } : {}),
        ...(Object.keys(values.customFields).length > 0
          ? { customFields: values.customFields as StepTaskInput['customFields'] }
          : {}),
      },
    };
  }

  /**
   * Исполнители задач по правилу шаблона (#436): `people` — один человек на
   * все задачи шага, `picked` — сам отмеченный сотрудник, `picked_head` —
   * руководитель отмеченного подразделения. Ключ — значение галочки (`''` —
   * одиночная задача). Нет пары (уволен, у подразделения нет руководителя) —
   * значения нет: окно покажет пустое обязательное поле.
   */
  private assigneeDefaults(
    tx: TransactionClient,
    rule: TaskTemplate['assignee'],
    source: ConditionRecordData,
    keys: readonly string[],
  ): Promise<ReadonlyMap<string, StepDefaultAssignee>> {
    return resolveDefaultAssigneesMap({
      rule,
      keys,
      tx,
      profiles: this.profiles,
      resolvePeople: (people) => this.peopleOf(tx, people, source),
      resolveDepartmentHeads: (ids) => this.picks.headsOf(ids, tx),
    });
  }

  /** Человек правила «из записи/поля/роли» — первый подходящий: та же
   *  выборка владельца записи, что у исполнителя шагов. */
  private async peopleOf(
    tx: TransactionClient,
    people: StepPeople,
    source: ConditionRecordData,
  ): Promise<StepDefaultAssignee> {
    const resolved = await this.targets.find(source.kind)?.resolvePeople?.(tx, source.id, people);
    const [id] = resolved ?? [];
    return id ? ((await resolveAssigneeNames(this.profiles, [id], tx)).get(id) ?? null) : null;
  }

  /** Варианты галочек с отметкой «уже выдано» и исполнителем по умолчанию (#436). */
  private async picksOf(
    tx: TransactionClient,
    step: CreateTasksStep,
    source: ConditionRecordData,
    actor: ProjectActor,
    options: readonly PickOption[],
    defaults: ReadonlyMap<string, StepDefaultAssignee>,
  ): Promise<StepPickOption[]> {
    if (step.mode.kind !== 'per_value') return [];
    const issued = step.untilClosed
      ? await this.issuedOf(tx, source, step.id, actor)
      : new Map<string, StepPickOption['issued']>();
    return options.map((o) => ({
      ...o,
      assignee: defaults.get(o.value) ?? null,
      issued: issued.get(o.value) ?? null,
    }));
  }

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
    const taskIds = origins.filter((o) => o.valueKey !== null).map((o) => o.taskId);
    if (taskIds.length === 0) return new Map();
    const visible = await this.tasks.visibleForMany(taskIds, actor);
    return buildIssuedOriginsMap(origins, visible);
  }
}
