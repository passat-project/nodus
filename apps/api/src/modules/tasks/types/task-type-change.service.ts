import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  TASK_EVENTS,
  type AuthUser,
  type ChangeTaskTypeBody,
  type TaskListItem,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { buildStageFlagIndex } from '../../../core/lists/stage-flag-index.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import {
  actorRoles,
  audienceIds,
  buildTaskAccessOptions,
  taskAccess,
} from '../access/task-access.js';
import { invalidateAllTaskDecidersCaches, TaskDeciders } from '../access/task-deciders.service.js';
import { TaskProjectRights } from '../access/task-project-rights.js';
import { TaskHoldersService } from '../holders/task-holders.service.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { TaskCreatePolicy } from '../tasks/task-create.policy.js';
import { lockProjectThenTask, runTaskTx } from '../tasks/task-lock.helper.js';
import { filterActiveTaskAudience } from '../tasks/task-project-move.guard.js';
import { TasksQueryService } from '../tasks/tasks-query.service.js';
import { TasksRepository } from '../tasks/tasks.repository.js';
import { TasksService } from '../tasks/tasks.service.js';
import { StageMover } from '../workflow/stage-mover.js';
import { WORKFLOW_PRESS, type WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import { TaskCreationScope } from '../tasks/task-creation-scope.service.js';
import {
  NUMBER_ISSUE,
  numberingFailureException,
  type NumberIssue,
} from '../../custom-fields/ports/number-issue.port.js';
import {
  FORMULA_TITLE_EVALUATOR,
  type FormulaTitleEvaluator,
} from '../../custom-fields/ports/formula-title.port.js';
import { recomputeHiddenTaskTitle } from '../tasks/task-auto-title.js';
import { TaskFormulaService } from '../tasks/task-formula.service.js';
import {
  assertOpenNonIssuedTargetStage,
  checkTaskTypeChangeAllowed,
  resolveTargetTypePolicyPatch,
} from './task-type-change.helper.js';

/**
 * Смена типа задачи (#378): право правки (постановщик / исполнитель /
 * task.manage_any — как у PATCH). Если текущего статуса нет в новом маршруте
 * — обязателен `stageId`; переезд стадии — общий помощник StageMover
 * (cause=type_change), событие `task.type_changed` участникам. Тип чужой
 * категории (письмо) — 404: задача не идёт по маршруту письма (ADR-0024).
 */
@Injectable()
export class TaskTypeChangeService {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly query: TasksQueryService,
    private readonly tasks: TasksRepository,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    private readonly mover: StageMover,
    private readonly eventBus: EventBus,
    private readonly taskService: TasksService,
    @Inject(NUMBER_ISSUE) private readonly numberIssue: NumberIssue,
    @Inject(WORKFLOW_PRESS) private readonly press: WorkflowPress,
    private readonly scope: TaskCreationScope,
    @Optional() private readonly holders?: TaskHoldersService,
    @Optional() private readonly taskFormulas?: TaskFormulaService,
    @Optional()
    @Inject(FORMULA_TITLE_EVALUATOR)
    private readonly titleEvaluator?: FormulaTitleEvaluator,
    @Optional() private readonly deciders?: TaskDeciders,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
    @Optional() private readonly projectRights?: TaskProjectRights,
    @Optional() private readonly policy?: TaskCreatePolicy,
  ) {}

  async change(user: AuthUser, taskId: string, body: ChangeTaskTypeBody): Promise<TaskListItem> {
    const viewer =
      typeof this.query.viewer === 'function' ? await this.query.viewer(user) : undefined;
    const row = await this.query.visibleRow(user, taskId, undefined, viewer);
    const baseRoles = actorRoles(row, user.id);
    const roles = this.projectRights
      ? await this.projectRights.supplement(baseRoles, user.id, row.projectId)
      : baseRoles;
    const preOpts =
      typeof this.projectRights?.accessOptions === 'function'
        ? await this.projectRights.accessOptions(user, row, viewer)
        : buildTaskAccessOptions(row, viewer);
    const access = taskAccess(roles, user.permissions, preOpts);
    if (!access.canEdit) throw DomainException.forbidden('Task edit not allowed');
    // У закрытой задачи, задачи с выданным результатом или замороженными полями тип зафиксирован (#557).
    await checkTaskTypeChangeAllowed(this.catalog, taskId, row);
    const nextType = await this.catalog.typeById(body.typeId);
    if (!nextType || nextType.archivedAt || nextType.category !== 'task') {
      throw DomainException.notFound('Process type not found');
    }
    if (nextType.id === row.typeId) return this.taskService.listItem(user, taskId);
    // Доступ к целевому типу (#432, Р6): невидимый — 403 reason=view,
    // без права создания — 403 reason=not_creatable.
    await this.catalog.resolveType(nextType.id, {
      category: 'task',
      requireCreatable: true,
      actorId: user.id,
    });
    const workflowId = nextType.workflowId;
    const stages = await this.catalog.liveStages(workflowId);
    const sameStage = stages.find((s) => s.id === row.stageId);
    const stageId = sameStage?.id ?? body.stageId;
    if (!stageId) {
      throw new DomainException(
        ErrorCode.WORKFLOW_MIGRATION_REQUIRED,
        'Current stage is not in the new workflow — stageId is required',
        { stages: [{ stageId: row.stageId, count: 1 }] },
      );
    }
    const target = stages.find((s) => s.id === stageId);
    if (!target) throw DomainException.notFound('Stage not found');
    // Запрет обхода маршрута и закрытия через выбор финальной/выданной стадии (W3-02).
    assertOpenNonIssuedTargetStage(target, workflowId, stages);

    await runTaskTx(this.txRunner, async (tx) => {
      await lockProjectThenTask(
        tx,
        { tasks: this.tasks, projects: this.projects },
        taskId,
        row.projectId,
      );
      const task = await this.tasks.findWithParticipants(taskId, tx);
      if (task.deletedAt != null) throw DomainException.notFound('Task not found');
      const freshRoles = this.projectRights
        ? await this.projectRights.supplement(
            actorRoles(task, user.id),
            user.id,
            task.projectId,
            tx,
          )
        : actorRoles(task, user.id);
      const freshOpts =
        typeof this.projectRights?.accessOptions === 'function'
          ? await this.projectRights.accessOptions(user, task, viewer, tx)
          : buildTaskAccessOptions(task, viewer);
      if (!taskAccess(freshRoles, user.permissions, freshOpts).canEdit) {
        throw DomainException.forbidden('Task edit not allowed');
      }
      await checkTaskTypeChangeAllowed(this.catalog, taskId, task, tx);
      // Запрещаем смену типа при открытом раунде коллективного сбора (W3-02).
      if (
        typeof this.press.hasOpenRound === 'function' &&
        (await this.press.hasOpenRound(tx, 'task', taskId))
      ) {
        throw new DomainException(
          ErrorCode.CONFLICT,
          'Cannot change task type while a press round is open',
          { taskId },
          409,
        );
      }
      // «Где создаётся» (#665): тип, запрещённый в текущем проекте/папке,
      // не ставится и существующей задаче (старые записи живут).
      await this.scope.assertCreate(
        nextType,
        {
          projectId: task.projectId,
          nodeId: task.nodeId,
        },
        tx,
      );
      // Берём FOR SHARE на маршруте и перечитываем стадию и список стадий в той же tx:
      // сериализует смену типа с параллельной публикацией (без записи в архивную/выданную стадию).
      const freshTarget = this.catalog.lockWorkflowAndStage
        ? await this.catalog.lockWorkflowAndStage(tx, workflowId, stageId, false)
        : await this.catalog.findLiveStage(stageId, tx);
      if (!freshTarget) throw DomainException.notFound('Stage not found');
      const freshStages = await this.catalog.liveStages(workflowId, tx);
      assertOpenNonIssuedTargetStage(freshTarget, workflowId, freshStages);
      // Применяем политику целевого типа: пресеты, обязательность полей и замки внутри tx (W3-02).
      const { updateData: policyPatch, nextCustomFields } = await resolveTargetTypePolicyPatch(
        nextType,
        task,
        user.id,
        this.policy,
        tx,
      );
      // Смена типа на тип с «при создании» (#630): место счёта проверяется
      // ДО мутации; нет папки/проекта — 409, тип не меняется.
      const numberTarget = await this.taskService.numberTargetFor(tx, {
        typeId: nextType.id,
        nodeId: task.nodeId,
        projectId: task.projectId,
        parentId: task.parentId,
        customFields: nextCustomFields,
        actor: user,
      });
      const plan = await this.numberIssue.planOnCreate(tx, numberTarget, {
        source: 'type_change',
        values: nextCustomFields,
        confirmEmpty: body.confirmEmptyNumberParts === true,
        actorId: user.id,
      });
      if (!plan.ok) throw numberingFailureException(plan.failure);
      await this.tasks.setType(tx, taskId, { typeId: nextType.id, workflowId });
      if (Object.keys(policyPatch).length > 0) {
        await this.tasks.updateFields(tx, taskId, policyPatch as never);
      }
      // Статус есть и в новом маршруте — стадия не меняется (без шума событий).
      if (freshTarget.id !== task.stageId) {
        const isResultIssued = buildStageFlagIndex(
          freshStages.map((s) => ({
            id: s.id,
            workflowId,
            sortOrder: s.sortOrder,
            systemState: s.systemState,
            outcome: s.outcome,
            resultIssued: s.resultIssued ?? false,
          })),
        ).issuedStageIds.has(freshTarget.id);
        const deciderIds = this.deciders
          ? (
              await this.deciders.idsForStage(
                tx,
                {
                  id: task.id,
                  workflowId,
                  stageId: freshTarget.id,
                  systemState: freshTarget.systemState,
                  creatorId: task.creatorId,
                  assigneeId: task.assigneeId,
                  projectId: task.projectId,
                  confidential: task.confidential,
                  customFields: (task.customFields ?? {}) as Record<string, unknown>,
                },
                { id: freshTarget.id, systemState: freshTarget.systemState },
              )
            ).slice(0, 200)
          : [];
        const deciderSet = new Set(deciderIds);
        const stageMeta = {
          transitionId: null,
          cause: 'type_change' as const,
          ...(deciderIds.length > 0 ? { deciderIds } : {}),
        };
        if (this.holders && typeof this.holders.awaitingIds === 'function') {
          await this.mover.apply(tx, task, { ...freshTarget, isResultIssued }, user.id, stageMeta, {
            resolveRoleActionUserIds: async () =>
              (await this.holders!.awaitingIds(tx, taskId)).filter((uid) => !deciderSet.has(uid)),
          });
        } else {
          await this.mover.apply(tx, task, { ...freshTarget, isResultIssued }, user.id, stageMeta);
        }
      }
      // Смена типа могла сменить маршрут и решающих — post-commit сброс кэша (#1616).
      invalidateAllTaskDecidersCaches();
      // Смена типа могла сменить маршрут/стадию: старый раунд закрывается,
      // новый стартует по кнопке новой стадии (или не стартует — обычная).
      await this.press.ensureForStage(tx, 'task', taskId, {
        notify: true,
        actorId: user.id,
      });
      const numbers = await plan.issue(tx, taskId);
      if (Object.keys(numbers).length > 0) {
        await this.tasks.updateFields(tx, taskId, {
          customFields: { ...nextCustomFields, ...numbers } as never,
        });
      }
      // BIZ-08 + BIZ-16: материализуем формулы привязки нового типа и пересчитываем скрытое автоназвание.
      await this.taskFormulas?.materializeBindings(tx, user.id, taskId, {
        placeId: nextType.id,
        includeActor: true,
      });
      await recomputeHiddenTaskTitle({
        tx,
        repo: this.tasks,
        catalog: this.catalog,
        titleEvaluator: this.titleEvaluator,
        taskId,
        typeId: nextType.id,
        actor: user,
      });
      const parentAudience =
        task.parentId && typeof this.tasks.parentAudienceIds === 'function'
          ? await this.tasks.parentAudienceIds(tx, task.parentId)
          : [];
      const audience = await filterActiveTaskAudience(
        this.projects,
        { ...task, systemState: freshTarget.systemState },
        audienceIds(task),
        tx,
      );
      await this.eventBus.emit(
        tx,
        TASK_EVENTS.TYPE_CHANGED,
        {
          taskId: task.id,
          number: task.number,
          audience,
          title: task.title,
          typeId: nextType.id,
          typeName: nextType.name,
          fromTypeId: row.typeId,
          workflowId,
          stageId: freshTarget.id,
          stageName: freshTarget.name,
          parentId: task.parentId,
          projectId: task.projectId,
          nodeId: task.nodeId,
          ...(parentAudience.length > 0 ? { parentAudience } : {}),
        },
        { actorId: user.id, aggregateType: 'task', aggregateId: task.id },
      );
      // #438: пересчёт держателей после смены типа/маршрута до ответа клиенту.
      if (this.holders) await this.holders.recompute(tx, taskId);
    });
    return this.taskService.listItem(user, taskId);
  }
}
