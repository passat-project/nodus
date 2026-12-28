/* eslint-disable nodus-internal/max-lines-warn -- правка задачи, проверка гранулярных прав и reorder в одном сервисе мутаций (#1961) */
import { Inject, Injectable, Optional } from '@nestjs/common';
import { ErrorCode, type AuthUser, type TaskListItem, type TaskUpdateBody } from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  WORKFLOW_ENGINE,
  type WorkflowEnginePort,
} from '../../workflows/ports/workflow-engine.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { actorRoles, buildTaskAccessOptions, taskAccess } from '../access/task-access.js';
import { TaskProjectRights } from '../access/task-project-rights.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  FORMULA_TITLE_EVALUATOR,
  type FormulaTitleEvaluator,
} from '../../custom-fields/ports/formula-title.port.js';
import { recomputeHiddenTaskTitle } from './task-auto-title.js';
import {
  applyTaskEditFields,
  closedTaskReparentError,
  prepareReparentBeforeTx,
  resolveTargetPlace,
  runSubtasksPlaceCascade,
  verifyReparentInTx,
} from './task-edit-reparent.helper.js';
import {
  assertCanLeaveProject,
  assertTaskProjectEditGuards,
  lockAffectedProjects,
} from './task-project-move.guard.js';
import { lockEditTargets } from './task-lock.helper.js';
import type { TaskDetailRow, TaskListRow } from './task-row.js';
import { TaskFieldsWriter } from './task-fields.writer.js';
import { WORKFLOW_PRESS, type WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import { TaskHoldersService } from '../holders/task-holders.service.js';
import { TaskCreationScope } from './task-creation-scope.service.js';
import { TaskFormulaService } from './task-formula.service.js';
import { TasksQueryService } from './tasks-query.service.js';
import { TasksRepository } from './tasks.repository.js';
import { TasksService } from './tasks.service.js';

const CORE_FIELD_KEYS = [
  'title',
  'description',
  'priority',
  'deadline',
  'plannedMinutes',
  'projectId',
  'nodeId',
] as const;

const FIELD_KEYS = [...CORE_FIELD_KEYS, 'assigneeId', 'parentId'] as const;

/** Проверяет гранулярные права PATCH задачи (#1961): «шапка» → `canEdit`,
 *  смена ответственного → `canDelegate`, родитель → `canCreateSubtask`,
 *  кастомные атрибуты → `canEditCustomFields`. */
function assertTaskEditPermissions(
  access: ReturnType<typeof taskAccess>,
  body: TaskEditBody,
  hasCustomFields: boolean,
): void {
  const hasCoreFields = CORE_FIELD_KEYS.some((k) => body[k] !== undefined);
  if (hasCoreFields && !access.canEdit) {
    throw DomainException.forbidden('Task edit not allowed');
  }
  if (body.assigneeId !== undefined && !access.canDelegate) {
    throw DomainException.forbidden('Task delegate not allowed');
  }
  if (body.parentId !== undefined && !access.canCreateSubtask) {
    throw DomainException.forbidden('Task parent change not allowed');
  }
  if (hasCustomFields && !access.canEditCustomFields) {
    throw DomainException.forbidden('Task custom fields edit not allowed');
  }
}

/** PATCH-тело контракта + перенос в узел структуры (#467): nodeId входит в
 *  `taskUpdateBodySchema`, приходит из дерева проекта (одиночный перенос) и
 *  BulkService (`set_node`); отдельного поля в карточке задачи нет. */
export type TaskEditBody = TaskUpdateBody & { nodeId?: string | null };

/**
 * PATCH задачи: перенос по глобальной оси (переход маршрута) и правка полей.
 * Правка — постановщик/ответственный/руководство проекта/task.manage_any.
 */
@Injectable()
export class TaskEditService {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly repo: TasksRepository,
    private readonly query: TasksQueryService,
    private readonly tasks: TasksService,
    private readonly writer: TaskFieldsWriter,
    private readonly formulas: TaskFormulaService,
    private readonly projectRights: TaskProjectRights,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(WORKFLOW_ENGINE) private readonly engine: WorkflowEnginePort,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Inject(WORKFLOW_PRESS) private readonly press: WorkflowPress,
    private readonly scope: TaskCreationScope,
    @Optional() private readonly holders?: TaskHoldersService,
    @Optional()
    @Inject(FORMULA_TITLE_EVALUATOR)
    private readonly titleEvaluator?: FormulaTitleEvaluator,
  ) {}

  async update(user: AuthUser, id: string, body: TaskEditBody): Promise<TaskListItem> {
    // Вычисляем контекст видимости ОДИН раз до транзакции, чтобы внутри tx не делать запросов мимо tx.
    const viewer =
      typeof this.query.viewer === 'function'
        ? await this.query.viewer(user, { freshProjects: true })
        : undefined;
    const row = await this.query.visibleRow(user, id, undefined, viewer);
    // Руководство проекта — уровень постановщика на его задачи (Р12):
    // «менять поля» и «закрывать забытые» любой задачи проекта.
    const roles = await this.projectRights.supplement(
      actorRoles(row, user.id),
      user.id,
      row.projectId,
    );
    const accessOpts =
      typeof this.projectRights.accessOptions === 'function'
        ? await this.projectRights.accessOptions(user, row, viewer)
        : buildTaskAccessOptions(row, viewer);
    const access = taskAccess(roles, user.permissions, accessOpts);
    const hasCustomFields =
      body.customFields !== undefined && Object.keys(body.customFields).length > 0;
    // Закрытую задачу нельзя перепривязать/открепить от родителя независимо от прав (#1965):
    // проверяем до правки полей, чтобы клиент получил доменный 409 TASK_CLOSED_REPARENT.
    if (
      body.parentId !== undefined &&
      body.parentId !== row.parentId &&
      row.systemState === 'closed'
    ) {
      throw closedTaskReparentError(id);
    }
    assertTaskEditPermissions(access, body, hasCustomFields);
    if (body.assigneeId) {
      await this.tasks.assertActiveUsers([body.assigneeId]);
    }
    const { reparenting, nextParentSnap, effectiveBody } = await prepareReparentBeforeTx({
      user,
      id,
      row,
      body,
      projects: this.projects,
      viewer,
      assertCanEditParent: (u, pid, innerTx, v) =>
        this.tasks.assertCanEditParent(u, pid, innerTx, v),
    });
    const effectiveFields = FIELD_KEYS.filter((k) => effectiveBody[k] !== undefined);
    if (
      effectiveBody.projectId !== undefined &&
      effectiveBody.projectId !== row.projectId &&
      row.projectId
    ) {
      await assertCanLeaveProject(this.projects, user, row.projectId);
    }
    await assertTaskProjectEditGuards(
      this.projects,
      user,
      row,
      effectiveBody,
      (u, pid, uids, innerTx) => this.assertProjectMembers(u, pid, uids, innerTx),
    );
    const descendantProjectIds =
      reparenting && nextParentSnap && typeof this.query.subtreeProjectIds === 'function'
        ? await this.query.subtreeProjectIds(id)
        : [];

    await this.txRunner.runRetryable(async (tx) => {
      const lockedProjects = await lockEditTargets(
        tx,
        { projects: this.projects, repo: this.repo },
        id,
        row,
        effectiveBody,
        lockAffectedProjects,
        descendantProjectIds,
      );
      const fresh = await this.query.visibleRow(user, id, tx, viewer);
      if (fresh.projectId !== row.projectId) {
        throw DomainException.conflict('Task project changed, retry');
      }
      // Сверяем `parentId` при ЛЮБОМ явно переданном `body.parentId !== undefined` (даже если
      // до tx оно совпадало с `row.parentId`), чтобы параллельный перенос/открепление до `FOR UPDATE`
      // не обходил запрет закрытой задачи и каскад поддерева (#1965).
      if (
        (body.parentId !== undefined && fresh.parentId !== row.parentId) ||
        (reparenting && fresh.nodeId !== row.nodeId)
      ) {
        throw DomainException.conflict('Task parent changed concurrently');
      }
      if (reparenting && fresh.systemState === 'closed') throw closedTaskReparentError(id);
      const freshRoles = await this.projectRights.supplement(
        actorRoles(fresh, user.id),
        user.id,
        fresh.projectId,
        tx,
      );
      const freshOpts =
        typeof this.projectRights.accessOptions === 'function'
          ? await this.projectRights.accessOptions(user, fresh, viewer, tx)
          : buildTaskAccessOptions(fresh, viewer);
      const freshAccess = taskAccess(freshRoles, user.permissions, freshOpts);
      assertTaskEditPermissions(freshAccess, effectiveBody, hasCustomFields);
      await verifyReparentInTx({
        tx,
        user,
        fresh,
        effectiveBody,
        nextParentSnap,
        viewer,
        assertCanEditParent: (u, pid, innerTx, v) =>
          this.tasks.assertCanEditParent(u, pid, innerTx, v),
      });
      await this.scope.assertChange(
        { typeId: fresh.typeId, projectId: fresh.projectId, nodeId: fresh.nodeId },
        { projectId: effectiveBody.projectId, nodeId: effectiveBody.nodeId },
        tx,
      );
      const { targetProjectId, targetNodeId, changingProject } = resolveTargetPlace(
        fresh,
        effectiveBody,
      );
      if (changingProject && fresh.projectId) {
        await assertCanLeaveProject(
          this.projects,
          user,
          fresh.projectId,
          lockedProjects.get(fresh.projectId),
          tx,
        );
      }
      await assertTaskProjectEditGuards(
        this.projects,
        user,
        fresh,
        effectiveBody,
        (u, pid, uids, innerTx) => this.assertProjectMembers(u, pid, uids, innerTx),
        tx,
      );
      if (effectiveFields.length > 0 || hasCustomFields) {
        await this.applyFields(tx, user, fresh, effectiveBody, effectiveFields);
        await runSubtasksPlaceCascade({
          tx,
          user,
          id,
          fresh,
          effectiveBody,
          reparenting,
          hasNextParent: Boolean(nextParentSnap),
          changingProject,
          targetProjectId,
          targetNodeId,
          lockedProjects,
          viewer,
          deps: {
            repo: this.repo,
            scope: this.scope,
            projects: this.projects,
            catalog: this.catalog,
            projectRights: this.projectRights,
            query: this.query,
            writer: this.writer,
            assertMembers: (u, pid, uids, innerTx) =>
              this.assertProjectMembers(u, pid, uids, innerTx),
          },
        });
      }
      if (body.assigneeId && body.assigneeId !== fresh.assigneeId) {
        // Сначала добавляем нового ответственного, затем снимаем прежнего и нового
        // (бывший соисполнитель, ставший ответственным, снимается из сбора `coexecutors`, W3-10).
        await this.press.syncAdded(tx, 'task', id, body.assigneeId);
        await this.press.syncRemoved(tx, 'task', id, [fresh.assigneeId, body.assigneeId], user);
      }
      // Переход по глобальной оси (W3-12): не зовём `press.ensureForStage` напрямую,
      // чтобы не перезапускать завершённый раунд в `completionBlocked` при DnD/переносе.
      // Перестановка внутри той же колонки канбана доступна и ответственным/соисполнителям (#1961).
      if (body.stageId)
        await this.moveGlobal(
          tx,
          user,
          fresh,
          body.stageId,
          body.index,
          freshAccess.canEdit || freshAccess.canEditCustomFields || freshRoles.has('creator'),
        );
      // #438: синхронный пересчёт держателей «Моих действий» в транзакции правки
      // (смена ответственного, кастомных полей решающего или стадии).
      if (this.holders) await this.holders.recompute(tx, id);
    });
    return this.tasks.listItem(user, id);
  }

  /** Проверяет допустимость назначения/привлечения участников в задачу проекта (#1794). */
  private assertProjectMembers(
    user: AuthUser,
    projectId: string,
    userIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<void> {
    return this.projects.assertTaskMembersAllowed
      ? this.projects.assertTaskMembersAllowed(user, projectId, userIds, tx)
      : this.projects.assertMembersAllowed(projectId, userIds, tx);
  }

  private applyFields(
    tx: TransactionClient,
    user: AuthUser,
    row: TaskDetailRow,
    body: TaskEditBody,
    fields: readonly string[],
  ): Promise<void> {
    return applyTaskEditFields({
      tx,
      user,
      row,
      body,
      fields,
      writer: this.writer,
      formulas: this.formulas,
      recomputeTitle: () =>
        recomputeHiddenTaskTitle({
          tx,
          repo: this.repo,
          catalog: this.catalog,
          titleEvaluator: this.titleEvaluator,
          taskId: row.id,
          typeId: row.typeId,
          actor: user,
        }),
    });
  }

  private async moveGlobal(
    tx: TransactionClient,
    user: AuthUser,
    row: TaskListRow,
    stageId: string,
    index: number | undefined,
    canEdit: boolean,
  ): Promise<void> {
    const currentStageId = await this.repo.stageIdOf(tx, row.id);
    if (currentStageId !== stageId) {
      const execution = await this.engine.execute(tx, row.id, 'task', user, { stageId });
      if (execution.stage.id !== stageId) {
        const current = await this.catalog.findLiveStage(currentStageId, tx);
        throw new DomainException(
          ErrorCode.WORKFLOW_TRANSITION_NOT_ALLOWED,
          'Transition not allowed',
          { ...(current ? { fromStageName: current.name } : {}) },
        );
      }
    } else if (!canEdit) {
      throw DomainException.forbidden('Reorder not allowed');
    }
    if (index !== undefined) {
      const stageOrder = await this.repo.stageKeyAt(tx, stageId, index, row.id);
      await this.repo.setStageOrder(tx, row.id, stageOrder);
      // Перестановка внутри той же стадии не проходит через StageMover — шлём событие,
      // чтобы у коллег обновился порядок карточек на канбане без F5 (#1452).
      if (currentStageId === stageId && typeof this.writer.emitStageReorder === 'function') {
        await this.writer.emitStageReorder(tx, user, row.id, stageId);
      }
    }
  }
}
