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
import { actorRoles, taskAccess } from '../access/task-access.js';
import { TaskProjectRights } from '../access/task-project-rights.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  FORMULA_TITLE_EVALUATOR,
  type FormulaTitleEvaluator,
} from '../../custom-fields/ports/formula-title.port.js';
import { recomputeHiddenTaskTitle } from './task-auto-title.js';
import { cascadeSubtasksNodeMove } from './task-branch.js';
import { assertCanLeaveProject, lockAffectedProjects } from './task-project-move.guard.js';
import type { TaskDetailRow, TaskListRow } from './task-row.js';
import { TaskFieldsWriter } from './task-fields.writer.js';
import { WORKFLOW_PRESS, type WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import { TaskHoldersService } from '../holders/task-holders.service.js';
import { TaskCreationScope } from './task-creation-scope.service.js';
import { TaskFormulaService } from './task-formula.service.js';
import { TasksQueryService } from './tasks-query.service.js';
import { TasksRepository } from './tasks.repository.js';
import { TasksService } from './tasks.service.js';

const FIELD_KEYS = [
  'title',
  'description',
  'priority',
  'deadline',
  'plannedMinutes',
  'assigneeId',
  'parentId',
  'projectId',
  'nodeId',
] as const;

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
    const row = await this.query.visibleRow(user, id);
    // Руководство проекта — уровень постановщика на его задачи (Р12):
    // «менять поля» и «закрывать забытые» любой задачи проекта.
    const roles = await this.projectRights.supplement(
      actorRoles(row, user.id),
      user.id,
      row.projectId,
    );
    const access = taskAccess(roles, user.permissions);
    const fields = FIELD_KEYS.filter((k) => body[k] !== undefined);
    const hasCustomFields =
      body.customFields !== undefined && Object.keys(body.customFields).length > 0;
    if ((fields.length > 0 || hasCustomFields) && !access.canEdit)
      throw DomainException.forbidden('Task edit not allowed');
    if (body.assigneeId) {
      await this.tasks.assertActiveUsers([body.assigneeId]);
      // Секретный проект: новый ответственный обязан состоять в проекте —
      // проверка нужна и без переноса (PATCH assigneeId, вердикт 29.10).
      // При переносе ответственного проверит целевой проект (ниже), а не
      // покидаемый: иначе вынос из секретного требует членства в нём.
      if (row.projectId && (body.projectId === undefined || body.projectId === row.projectId)) {
        await this.projects.assertMembersAllowed(row.projectId, [body.assigneeId]);
      }
    }
    // Перенос между проектами (#52 Р5): видимость проекту актёру, состав
    // секретного (все люди задачи после правки — участники), не-архивность.
    if (body.projectId !== undefined && body.projectId !== row.projectId) {
      if (row.projectId) {
        await assertCanLeaveProject(this.projects, user, row.projectId);
      }
      if (body.projectId) {
        await this.projects.assertTaskProjectVisible(user, body.projectId);
        const assignee = body.assigneeId ?? row.assigneeId;
        // Наблюдатель прав на задачу не получает — проверяем только соисполнителей, как под локом ниже (BIZ-13).
        await this.projects.assertMembersAllowed(body.projectId, [
          row.creatorId,
          assignee,
          ...row.participants.filter((p) => p.role === 'coexecutor').map((p) => p.userId),
        ]);
      }
    }
    if (body.parentId === id) {
      throw new DomainException(ErrorCode.TASK_PARENT_CYCLE, 'Task cannot be its own parent');
    }
    if (body.parentId !== undefined && body.parentId !== row.parentId) {
      if (body.parentId) {
        const nextParent = await this.tasks.assertCanEditParent(user, body.parentId);
        if (nextParent.systemState === 'closed') {
          throw new DomainException(
            ErrorCode.TASK_PARENT_CLOSED,
            'Parent task is closed',
            { parentId: body.parentId },
            409,
          );
        }
      }
      if (row.parentId) await this.tasks.assertCanEditParent(user, row.parentId);
    }

    // Повтор на deadlock (#1109): внутри только БД и outbox, а DnD-перенос зовёт `engine.execute`.
    await this.txRunner.runRetryable(async (tx) => {
      const lockedProjects = await lockAffectedProjects(this.projects, tx, [
        row.projectId,
        body.projectId,
      ]);
      // DATA-01: advisory-лок дерева задач берём ДО построчного лока задачи при смене
      // `parentId` или `nodeId` (каскад подзадач) — исключает AB-BA deadlock 40P01.
      if (body.parentId !== undefined || body.nodeId !== undefined) await this.repo.lockTree(tx);
      // При привязке к родителю блокируем текущую задачу и родителя в порядке `id ASC`
      // и перепроверяем `parent.systemState === 'closed'` под замком (защита от TOCTOU).
      if (
        body.parentId &&
        body.parentId !== row.parentId &&
        typeof this.repo.lockMany === 'function'
      ) {
        await this.repo.lockMany(tx, [id, body.parentId]);
        if (typeof this.repo.findWithParticipants === 'function') {
          const freshParent = await this.repo.findWithParticipants(body.parentId, tx);
          if (freshParent.systemState === 'closed') {
            throw new DomainException(
              ErrorCode.TASK_PARENT_CLOSED,
              'Parent task is closed',
              { parentId: body.parentId },
              409,
            );
          }
        }
      } else {
        // Смена ответственного при открытом раунде (#434, security): проверка
        // идёт под FOR UPDATE и по свежей строке — иначе параллельный старт
        // раунда оставит старого ответственного в сборе.
        await this.repo.lock(tx, id);
      }
      const fresh = await this.query.visibleRow(user, id);
      // «Где создаётся» (#665): перенос в проект/папку проверяется по
      // итоговому месту — до записи; смена проекта узел обнуляет.
      await this.scope.assertChange(
        { typeId: fresh.typeId, projectId: fresh.projectId, nodeId: fresh.nodeId },
        { projectId: body.projectId, nodeId: body.nodeId },
      );
      const targetProjectId = body.projectId === undefined ? fresh.projectId : body.projectId;
      const assigneeAfter = body.assigneeId ?? fresh.assigneeId;
      const changingProject = body.projectId !== undefined && body.projectId !== fresh.projectId;
      const changingAssignee =
        body.assigneeId !== undefined && body.assigneeId !== fresh.assigneeId;
      // Покидаемый проект перепроверяем ПОД ЛОКОМ внутри tx (защита от TOCTOU и архива).
      if (changingProject && fresh.projectId) {
        await assertCanLeaveProject(
          this.projects,
          user,
          fresh.projectId,
          lockedProjects.get(fresh.projectId),
          tx,
        );
      }
      if (targetProjectId && (changingProject || changingAssignee)) {
        // DATA-02: передаём tx внутрь проверок под FOR UPDATE — не занимаем 2-е соединение пула.
        if (changingProject) {
          await this.projects.assertTaskProjectVisible(user, body.projectId!, tx);
        }
        await this.projects.assertMembersAllowed(
          targetProjectId,
          changingProject
            ? [
                fresh.creatorId,
                assigneeAfter,
                // Наблюдатель прав на задачу не получает — состав секретного
                // проекта его не ограничивает (#541, security-аудит).
                ...fresh.participants.filter((p) => p.role === 'coexecutor').map((p) => p.userId),
              ]
            : [assigneeAfter],
          tx,
        );
      }
      if (fields.length > 0 || hasCustomFields) {
        await this.applyFields(tx, user, fresh, body, fields);
        // Каскадный перенос живых подзадач в целевую папку с проверкой прав, замков, scope и аудитом (#557).
        if (body.nodeId !== undefined && body.nodeId !== fresh.nodeId && !changingProject) {
          const isProjectManagement = targetProjectId
            ? (await this.projectRights.supplement(new Set(), user.id, targetProjectId)).has(
                'creator',
              )
            : false;
          await cascadeSubtasksNodeMove(
            tx,
            this.repo,
            this.scope,
            id,
            targetProjectId,
            body.nodeId,
            {
              actor: user,
              isProjectManagement,
              catalog: this.catalog,
              ...(typeof this.query.visibleIdsAmong === 'function'
                ? { visibleIds: (childIds) => this.query.visibleIdsAmong(user, childIds) }
                : {}),
              emitMoved: (innerTx, childId, prevNodeId, nextId) =>
                this.writer.emitCascadeNodeMove(innerTx, user, childId, prevNodeId, nextId),
            },
          );
        }
      }
      if (body.assigneeId && body.assigneeId !== fresh.assigneeId) {
        // Сначала добавляем нового ответственного, затем снимаем прежнего (DATA-08),
        // чтобы открытый сбор с одним участником не закрылся преждевременно как пустой.
        await this.press.syncAdded(tx, 'task', id, body.assigneeId);
      }
      if (changingAssignee) {
        // Прежний ответственный уходит из сбора, если его больше не даёт
        // источник кнопки; если он остался соисполнителем — останется.
        await this.press.syncRemoved(tx, 'task', id, [fresh.assigneeId], user);
      }
      // Смена стадии не должна обходить сбор (#434): раунд по настройке
      // текущей стадии стартует здесь, в мутации, а не при чтении карточки.
      if (body.stageId) await this.press.ensureForStage(tx, 'task', id);
      if (body.stageId)
        await this.moveGlobal(tx, user, fresh, body.stageId, body.index, access.canEdit);
      // #438: синхронный пересчёт держателей «Моих действий» в транзакции правки
      // (смена ответственного, кастомных полей решающего или стадии).
      if (this.holders) await this.holders.recompute(tx, id);
    });
    return this.tasks.listItem(user, id);
  }

  private async applyFields(
    tx: TransactionClient,
    user: AuthUser,
    row: TaskDetailRow,
    body: TaskEditBody,
    fields: readonly string[],
  ): Promise<void> {
    // Доменная логика правки полей — общий писатель (#380): окно перехода
    // правит поля тем же кодом (локи, перепривязка, события).
    const { customFieldChanges } = await this.writer.apply(
      tx,
      user,
      row,
      {
        title: body.title,
        description: body.description,
        priority: body.priority,
        plannedMinutes: body.plannedMinutes,
        parentId: body.parentId,
        projectId: body.projectId,
        nodeId: body.nodeId,
        deadline: body.deadline,
        assigneeId: body.assigneeId,
        customFields: body.customFields,
      },
      fields,
      // Причина правки закреплённого (#496, Р4): постановщик и право
      // `task.edit_locked` без неё получат 422 `FIELD_LOCKED`.
      { ...(body.lockReason !== undefined ? { lockReason: body.lockReason } : {}) },
    );
    // Синхронный пересчёт формул в той же tx (#632): ответ PATCH и любой
    // следующий GET обязаны нести свежие значения — асинхронный обработчик
    // опаздывает на цикл диспетчера, и карточка «отстаёт на шаг».
    if (customFieldChanges.length > 0) {
      await this.formulas.recalcOwnAfterValuesChange(
        tx,
        user.id,
        row.id,
        customFieldChanges.map((change) => change.fieldId),
      );
    }
    // BIZ-16: пересчитываем скрытое автоназвание (`hideTitle` + `titleFormula`) при правке полей.
    await recomputeHiddenTaskTitle({
      tx,
      repo: this.repo,
      catalog: this.catalog,
      titleEvaluator: this.titleEvaluator,
      taskId: row.id,
      typeId: row.typeId,
      actor: user,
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
        const current = await this.catalog.findLiveStage(currentStageId);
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
