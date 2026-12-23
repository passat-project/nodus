import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  buildCreationLocks,
  effectiveCreationForm,
  ErrorCode,
  isPreOpenBranchCondition,
  TASK_EVENTS,
  type CreateTaskBody,
  type CustomFieldValues,
  type WorkflowStartBranch,
} from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  NIL_SYNTHETIC_HOST_ID,
  selectMatchingStartBranch,
} from '../../../core/workflows/start-branch-select.js';
import type {
  StepOpenOrigin,
  StepTaskCreateInput,
  WorkflowTaskCreator,
} from '../../../core/ports/workflow-step-target.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import {
  FORMULA_TITLE_EVALUATOR,
  type FormulaTitleEvaluator,
} from '../../custom-fields/ports/formula-title.port.js';
import { NUMBER_ISSUE, type NumberIssue } from '../../custom-fields/ports/number-issue.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { LETTER_LOCK, type LetterLock } from '../../correspondence/ports/letter-lock.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { audienceIds } from '../access/task-access.js';
import { filterActiveTaskAudience } from '../tasks/task-project-move.guard.js';
import { TaskDeciders } from '../access/task-deciders.service.js';
import { RelationsRepository } from '../activity/relations.repository.js';
import { ChecklistRepository } from '../checklist/checklist.repository.js';
import { WORKFLOW_PRESS, type WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import { TaskHoldersService } from '../holders/task-holders.service.js';
import { participantRows } from '../tasks/task-create.mapper.js';
import { TaskCreatePolicy } from '../tasks/task-create.policy.js';
import { TaskCreationScope } from '../tasks/task-creation-scope.service.js';
import { resolveCreateStage } from '../tasks/task-create.stage.js';
import { createTaskInTx, type TaskCreateDeps } from '../tasks/task-create.tx.js';
import { TasksRepository } from '../tasks/tasks.repository.js';
import { RecordOriginsRepository } from './record-origins.repository.js';

/**
 * Создатель задач для шагов кнопок и правил (#436, ADR-0037 п.6) — реализация
 * порта `WorkflowTaskCreator` модуля задач. Шаг «Создать задачи по шаблону»
 * приносит всё посчитанное (тип, название, поля, место, исполнителя, срок);
 * здесь — создание ОТ ИМЕНИ СИСТЕМЫ в транзакции нажатия: тем же путём, что
 * обычное создание (`createTaskInTx`), но без прав нажавшего на папку/проект.
 * Правила данных действуют: применимость типа к месту (#665), живой
 * исполнитель, состав секретного проекта, номера, замки формы создания.
 *
 * Созданная задача помнит происхождение (`record_origins`): из какой записи,
 * какой кнопкой/правилом, за какое отмеченное значение. `tasks.source` для
 * этого не годится — там дедуп «В задачу» из чата.
 */
@Injectable()
export class TaskStepCreator implements WorkflowTaskCreator {
  constructor(
    private readonly tasks: TasksRepository,
    private readonly checklist: ChecklistRepository,
    @Inject(WORKFLOW_PRESS) private readonly press: WorkflowPress,
    private readonly relations: RelationsRepository,
    private readonly origins: RecordOriginsRepository,
    private readonly policy: TaskCreatePolicy,
    private readonly scope: TaskCreationScope,
    private readonly eventBus: EventBus,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields: CustomFieldRegistry,
    @Inject(NUMBER_ISSUE) private readonly numberIssues: NumberIssue,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Inject(LETTER_LOCK) private readonly letters: LetterLock,
    @Optional() private readonly holders?: TaskHoldersService,
    @Optional() @Inject(FORMULA_CELLS) private readonly formulas?: FormulaCells,
    @Optional()
    @Inject(FORMULA_TITLE_EVALUATOR)
    private readonly titleEvaluator?: FormulaTitleEvaluator,
    @Optional() private readonly deciders?: TaskDeciders,
    @Optional() private readonly logger?: PinoLogger,
  ) {
    this.logger?.setContext(TaskStepCreator.name);
  }

  async create(
    tx: TransactionClient,
    input: StepTaskCreateInput,
  ): Promise<{ id: string; name: string }> {
    // Тип шаблона: категория и живость — каталогом. Доступ нажавшего к типу не
    // спрашиваем (шаг выполняет настроенное), но архивный тип — 404.
    const type = await this.catalog.resolveType(input.typeId, { category: 'task' });
    const body: CreateTaskBody = {
      title: input.title,
      ...(input.description ? { description: input.description } : {}),
      typeId: type.id,
      projectId: input.projectId ?? undefined,
      nodeId: input.nodeId ?? undefined,
      parentId: input.parentId ?? undefined,
      assigneeId: input.assigneeId ?? undefined,
      ...(input.coexecutorIds ? { coexecutorIds: input.coexecutorIds } : {}),
      ...(input.observerIds ? { observerIds: input.observerIds } : {}),
      priority: input.priority,
      deadline: input.deadline ?? undefined,
      customFields: input.customFields as CustomFieldValues,
    };
    // Фаза A (#1808 Р8): в фоновом правиле (`rule`) `branchActor` пустой, чтобы
    // `current_user` не подменялся ответственным триггера (`record_user(creator)` работает).
    const branchActor =
      input.origin.ownerKind === 'rule' ? undefined : { id: input.creatorId, permissions: [] };
    const preOpenBranches = (type.startBranches ?? []).filter((branch) =>
      isPreOpenBranchCondition(branch.condition),
    );
    let preBranch: WorkflowStartBranch | null = null;
    if (preOpenBranches.length > 0 && this.formulas?.evaluateBatch) {
      const outcomes = await this.formulas.evaluateBatch(
        'task',
        NIL_SYNTHETIC_HOST_ID,
        preOpenBranches.map((branch) => branch.condition),
        {
          actor: branchActor,
          trustHost: true,
          tx,
          hostData: {
            kind: 'task',
            id: NIL_SYNTHETIC_HOST_ID,
            values: {},
            system: { creator: input.creatorId, assignee: input.assigneeId ?? input.creatorId },
            projectId: input.projectId ?? null,
            parentId: input.parentId ?? null,
            nodeId: input.nodeId ?? null,
            placeId: type.id,
            confidential: Boolean(input.confidential),
          },
        },
      );
      preBranch = selectMatchingStartBranch(preOpenBranches, outcomes, {
        workflowId: type.workflowId,
        logger: this.logger,
      });
    }
    const activeForm =
      preBranch?.formMode === 'custom' && preBranch.form
        ? preBranch.form
        : effectiveCreationForm(type.creationForm, type.category);
    // Скрытые значения активной формы важнее шаблона (Р4): шаблон — такой же
    // «ввод», как тело запроса создания.
    const withPresets = await this.policy.withPresets(type, body, activeForm);
    // Форма создания в окне шага (#463): обязательность проверяет та же
    // политика, что у `POST /tasks` (422 PROCESS_TYPE_FIELDS_REQUIRED).
    const assigneeId = withPresets.assigneeId ?? input.creatorId;
    // Участники — только действующие (как ответственный): шаг не назначает
    // задачу уволенному ни исполнителем, ни соисполнителем/наблюдателем.
    await this.assertActiveUsers(
      [assigneeId, ...(withPresets.coexecutorIds ?? []), ...(withPresets.observerIds ?? [])],
      tx,
    );
    const participants = participantRows(withPresets, input.creatorId, assigneeId);
    // «Где создаётся» (#665): тип проекта, вид папки и «без проекта» — та же
    // проверка, что у двери создания; передаём `tx`, чтобы видеть незакоммиченные проект/папки (#38).
    await this.scope.assertCreate(
      type,
      {
        projectId: withPresets.projectId ?? null,
        nodeId: withPresets.nodeId ?? null,
      },
      tx,
    );
    const workflowStages = await this.catalog.liveStages(type.workflowId);
    const { initial, requested, targetIsInitial } = resolveCreateStage(
      workflowStages,
      null,
      withPresets.stageId,
    );
    const fieldLocks = buildCreationLocks(activeForm, input.creatorId, new Date().toISOString());
    const deps: TaskCreateDeps = {
      repo: this.tasks,
      checklist: this.checklist,
      registry: this.customFields,
      numbers: this.numberIssues,
      press: this.press,
      projects: this.projects,
      policy: this.policy,
      catalog: this.catalog,
      events: this.eventBus,
      ...(this.holders ? { holders: this.holders } : {}),
      ...(this.deciders ? { deciders: this.deciders } : {}),
      ...(this.formulas ? { formulas: this.formulas } : {}),
      ...(this.titleEvaluator ? { titleEvaluator: this.titleEvaluator } : {}),
      ...(this.logger ? { logger: this.logger } : {}),
    };
    const task = await createTaskInTx(deps, tx, {
      authorId: input.creatorId,
      actor: { id: input.creatorId, permissions: [] },
      branchActor,
      type,
      body: withPresets,
      activeForm,
      preBranch,
      workflowStages,
      assigneeId,
      participants,
      fieldLocks,
      initial,
      requested,
      targetIsInitial,
      assertProjectVisible: false,
      // Поручение из конфиденциального письма (#463) видно только участникам.
      confidential: input.confidential,
    });
    await this.origins.insert(tx, {
      taskId: task.id,
      ...input.origin,
      actorId: input.creatorId,
    });
    if (input.relation) await this.link(tx, task.id, input.relation, input.creatorId);
    return { id: task.id, name: task.title };
  }

  /** Незакрытые задачи, созданные шагом `stepId` из записи: «уже выдано» в
   *  окне кнопки и защита от повтора. */
  openOrigins(
    tx: TransactionClient,
    source: { kind: string; id: string },
    stepId: string,
  ): Promise<StepOpenOrigin[]> {
    return this.origins.open(tx, source, stepId);
  }

  /** Строка-источник под `FOR UPDATE` (#436): у вложенного шага «для каждой
   *  записи» запись цикла движком не залочена, а пара «прочитал открытые
   *  происхождения → создал задачу» обязана быть атомарной — иначе два
   *  параллельных нажатия выдали бы дубль. Задача — замок репозитория;
   *  письмо — порт `LETTER_LOCK` (#1109), проект — порт `PROJECT_READER.lockProject`,
   *  папка (#865) — строка `project_nodes` под `FOR UPDATE`. */
  async lockSource(tx: TransactionClient, source: { kind: string; id: string }): Promise<void> {
    if (source.kind === 'task') {
      await this.tasks.lock(tx, source.id);
      return;
    }
    if (source.kind === 'letter') {
      await this.letters.lock(tx, source.id);
      return;
    }
    if (source.kind === 'node') {
      await tx.$executeRaw`SELECT 1 FROM project_nodes WHERE id = ${source.id}::uuid FOR UPDATE`;
      return;
    }
    if (source.kind === 'project') {
      await this.projects.lockProject(tx, source.id);
    }
  }

  /** Связь созданной задачи с исходной записью (место «связанная задача»):
   *  обе стороны получают `task.relation_changed` со своей аудиторией, как
   *  в `RelationsService.add` и `TaskStepTarget.link`. */
  private async link(
    tx: TransactionClient,
    taskId: string,
    relation: { kind: 'relates' | 'blocks' | 'precedes' | 'duplicates'; toTaskId: string },
    actorId: string,
  ): Promise<void> {
    const created = await this.relations.ensure(tx, {
      fromTaskId: taskId,
      toTaskId: relation.toTaskId,
      kind: relation.kind,
      createdBy: actorId,
    });
    if (!created) return;
    for (const id of [taskId, relation.toTaskId]) {
      // Вторая сторона могла быть удалена (мягко) — её карточку не обновлять.
      const roster = await this.tasks.findLiveRoster(id, tx);
      if (!roster) continue;
      const audience = await filterActiveTaskAudience(
        this.projects,
        roster,
        audienceIds(roster),
        tx,
      );
      await this.eventBus.emit(
        tx,
        TASK_EVENTS.RELATION_CHANGED,
        { taskId: roster.id, number: roster.number, audience },
        { actorId, aggregateType: 'task', aggregateId: roster.id },
      );
    }
  }

  /** Неактивные/неизвестные участники — 422, как у обычного создания:
   *  шаг не назначает задачу уволенному. */
  private async assertActiveUsers(
    userIds: readonly string[],
    tx: TransactionClient,
  ): Promise<void> {
    const ids = [...new Set(userIds)];
    if (ids.length === 0) return;
    const active = new Set(await this.profiles.filterActiveUserIds(ids, tx));
    const inactive = ids.filter((id) => !active.has(id));
    if (inactive.length === 0) return;
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Unknown or inactive user', {
      userIds: inactive,
    });
  }
}
