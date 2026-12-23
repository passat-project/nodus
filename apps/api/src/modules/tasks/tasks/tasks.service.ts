import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  buildCreationLocks,
  ErrorCode,
  type AuthUser,
  type CreateTaskBody,
  type TaskListItem,
} from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { actorRoles, taskAccess } from '../access/task-access.js';
import { TaskProjectRights } from '../access/task-project-rights.js';
import { CHAT_MESSAGE_ACCESS, type ChatMessageAccess } from '../../chat/message-access.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import {
  WORKFLOW_ENGINE,
  type WorkflowEnginePort,
} from '../../workflows/ports/workflow-engine.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import {
  FORMULA_TITLE_EVALUATOR,
  type FormulaTitleEvaluator,
} from '../../custom-fields/ports/formula-title.port.js';
import { withFormulaState } from './task-formula-state.js';
import { ChecklistRepository } from '../checklist/checklist.repository.js';
import { TaskDtoMapper } from './task-dto.mapper.js';
import { resolvePreOpenStartBranch } from './task-create-branch.helper.js';
import { resolveCreateStage } from './task-create.stage.js';
import {
  createTaskInTx,
  taskNumberTarget,
  type TaskCreateDeps,
  type TaskCreatePlan,
} from './task-create.tx.js';
import {
  emitTaskDeletedEvent,
  inheritParentAndValidateCreateTarget,
  validateEarlyParentAndPlace,
} from './tasks-create.helper.js';
import { TasksQueryService } from './tasks-query.service.js';
import { TaskCreatePolicy } from './task-create.policy.js';
import { NUMBER_ISSUE, type NumberIssue } from '../../custom-fields/ports/number-issue.port.js';
import type { NumberTarget } from '../../custom-fields/ports/number-host.port.js';
import { DuplicateTaskSourceError, TasksRepository } from './tasks.repository.js';
import { emitDeleteSideEffectEvents } from './task-tree-audience.helper.js';
import { WORKFLOW_PRESS, type WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import { TaskCreationScope } from './task-creation-scope.service.js';
import { TaskHoldersService } from '../holders/task-holders.service.js';
import { TaskDeciders } from '../access/task-deciders.service.js';

/**
 * Создание и удаление задач (правка и перенос — TaskEditService). Задача без
 * проекта и без колонки — обычный случай: встаёт в начальную стадию
 * маршрута своего типа (типы и стадии — данные модуля «Процессы», читаются
 * портом PROCESS_CATALOG_READER, ADR-0024) и в «Мой план» держателей.
 */
@Injectable()
export class TasksService {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly repo: TasksRepository,
    private readonly checklist: ChecklistRepository,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Inject(WORKFLOW_ENGINE) private readonly engine: WorkflowEnginePort,
    private readonly query: TasksQueryService,
    private readonly mapper: TaskDtoMapper,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Inject(CHAT_MESSAGE_ACCESS) private readonly messages: ChatMessageAccess,
    private readonly projectRights: TaskProjectRights,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields: CustomFieldRegistry,
    @Inject(FORMULA_CELLS) private readonly formulas: FormulaCells,
    private readonly policy: TaskCreatePolicy,
    @Inject(NUMBER_ISSUE) private readonly numberIssue: NumberIssue,
    @Inject(WORKFLOW_PRESS) private readonly press: WorkflowPress,
    private readonly scope: TaskCreationScope,
    @Optional() private readonly holders?: TaskHoldersService,
    @Optional()
    @Inject(FORMULA_TITLE_EVALUATOR)
    private readonly titleEvaluator?: FormulaTitleEvaluator,
    @Optional() private readonly deciders?: TaskDeciders,
    @Optional() private readonly logger?: PinoLogger,
  ) {
    this.logger?.setContext(TasksService.name);
  }

  /** Подзадача/перепривязка: родителя правят только те, кто может править
   *  его самого (наблюдатель или руководитель не блокируют чужую задачу
   *  гейтом «нет открытых подзадач» — находка security-гейта #37). */
  async assertCanEditParent(user: AuthUser, parentId: string) {
    const parent = await this.query.visibleRow(user, parentId);
    if (!taskAccess(actorRoles(parent, user.id), user.permissions).canEdit) {
      throw DomainException.forbidden('Parent task edit not allowed');
    }
    return parent;
  }

  /** Активные сотрудники из списка; иначе VALIDATION_FAILED (а не тихий пропуск). */
  async assertActiveUsers(ids: string[]): Promise<void> {
    const unique = [...new Set(ids)];
    const active = await this.profiles.filterActiveUserIds(unique);
    if (active.length !== unique.length) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Unknown or inactive user', {
        userIds: unique.filter((id) => !active.includes(id)),
      });
    }
  }

  async create(user: AuthUser, input: CreateTaskBody): Promise<TaskListItem> {
    // Тип и доступ к нему (Р6): явный выбор — 403 при невидимом/закрытом,
    // неявный «Стандартный» доступен всем (это тип быстрых входов).
    const type = await this.catalog.resolveType(input.typeId, {
      category: 'task',
      requireCreatable: input.typeId !== undefined,
      actorId: user.id,
    });
    // Ранняя проверка родителя и места ДО Фазы A (#1808 Р8), чтобы сохранять
    // исходные 422/409/403 коды и не прогонять формулы по невидимому месту.
    const { parent, preProjectId, preNodeId } = await validateEarlyParentAndPlace({
      user,
      input,
      projects: this.projects,
      assertCanEditParent: (actor, parentId) => this.assertCanEditParent(actor, parentId),
    });

    // Фаза A (#1808 Р8): вычисляем pre-open ветки старта до `withPresets`,
    // чтобы применить скрытые значения и замки именно активной формы ветки.
    const { preBranch, activeForm } = await resolvePreOpenStartBranch({
      type,
      actor: user,
      preProjectId,
      parentId: input.parentId ?? null,
      preNodeId,
      formulas: this.formulas,
      logger: this.logger,
    });

    // Скрытые значения активной формы важнее введённого (Р4) — до всех проверок тела.
    const withPresets = await this.policy.withPresets(type, input, activeForm);
    // Подзадача наследует проект и узел структуры родителя; затем проверяются права и область (#467, #665, #1794).
    const { body, assigneeId, participants } = await inheritParentAndValidateCreateTarget({
      user,
      type,
      input,
      initialBody: withPresets,
      parent,
      preProjectId,
      projects: this.projects,
      scope: this.scope,
      assertCanEditParent: (actor, parentId) => this.assertCanEditParent(actor, parentId),
      assertActiveUsers: (ids) => this.assertActiveUsers(ids),
    });
    const message = body.sourceMessageId
      ? await this.messages.snapshot(body.sourceMessageId, user.id)
      : null;
    if (body.sourceMessageId) {
      if (!message) throw DomainException.notFound('Message not found');
      const existing = await this.findBySource(user, body.sourceMessageId);
      if (existing) return existing;
    }
    const workflowStages = await this.catalog.liveStages(type.workflowId);
    // Новая задача по умолчанию рождается в открытой стадии; если сработает
    // условная ветка старта — `createTaskInTx` подменит стартовую стадию (#1808 Р8).
    const { initial, requested, targetIsInitial } = resolveCreateStage(
      workflowStages,
      null,
      body.stageId,
    );
    // Замки окна создания (#496, Р4; по активной форме ветки #1808):
    // «Закрепить после создания» ставится в строку той же транзакцией.
    const fieldLocks = buildCreationLocks(activeForm, user.id, new Date().toISOString());

    // Ядро создания — одно на все двери (#436): обычное создание и шаг
    // «Создать задачи по шаблону» пишут задачу одним порядком.
    const createDeps: TaskCreateDeps = {
      repo: this.repo,
      checklist: this.checklist,
      registry: this.customFields,
      numbers: this.numberIssue,
      press: this.press,
      projects: this.projects,
      policy: this.policy,
      catalog: this.catalog,
      engine: this.engine,
      ...(this.holders ? { holders: this.holders } : {}),
      ...(this.deciders ? { deciders: this.deciders } : {}),
      ...(this.titleEvaluator ? { titleEvaluator: this.titleEvaluator } : {}),
      ...(this.logger ? { logger: this.logger } : {}),
      formulas: this.formulas,
      events: this.eventBus,
    };
    const plan: TaskCreatePlan = {
      authorId: user.id,
      actor: user,
      branchActor: user,
      type,
      body,
      rawInput: input,
      activeForm,
      preBranch,
      workflowStages,
      assigneeId,
      participants,
      fieldLocks,
      initial,
      requested,
      targetIsInitial,
      assertProjectVisible: true,
    };
    const id = await this.txRunner
      .run(async (tx) => (await createTaskInTx(createDeps, tx, plan)).id)
      .catch(async (error: unknown) => {
        // Параллельный клик «В задачу» проиграл unique-индексу дедупа: отдаём
        // задачу победителя — как первый ответ, без 409.
        if (!(error instanceof DuplicateTaskSourceError) || !body.sourceMessageId) throw error;
        const winner = await this.repo.findLiveIdBySource(user.id, body.sourceMessageId);
        if (!winner) throw error;
        return winner;
      });
    return this.listItem(user, id);
  }

  async remove(user: AuthUser, id: string): Promise<void> {
    const row = await this.query.visibleRow(user, id);
    // Руководство проекта — уровень постановщика на его задачи (Р12):
    // «удалять ненужные» любой задачи проекта.
    const roles = await this.projectRights.supplement(
      actorRoles(row, user.id),
      user.id,
      row.projectId,
    );
    if (!taskAccess(roles, user.permissions).canDelete) {
      throw DomainException.forbidden('Only creator can delete task');
    }
    await this.txRunner.run(async (tx) => {
      // Единый порядок блокировок (#541): проект → дерево → задача.
      if (row.projectId) await this.projects.lockProject(tx, row.projectId);
      // Дети поднимаются к ближайшему ЖИВОМУ предку (родитель мог быть мягко
      // удалён параллельно — снимок row устаревает). Очередь дерева — та же
      // advisory-блокировка, что у смены родителя: удаление и перепривязка
      // не перекрещиваются.
      await this.repo.lockTree(tx);
      const heir = await this.repo.liveAncestorId(tx, id);
      const children =
        typeof this.repo.findChildrenWithParticipants === 'function'
          ? await this.repo.findChildrenWithParticipants(tx, id)
          : [];
      const heirAudience =
        heir && children.length > 0 && typeof this.repo.parentAudienceIds === 'function'
          ? await this.repo.parentAudienceIds(tx, heir)
          : [];
      const deletedAt = new Date();
      await this.repo.softDelete(tx, id, deletedAt);
      const stoppedTimers =
        typeof this.repo.stopRunningTimersForTask === 'function'
          ? await this.repo.stopRunningTimersForTask(tx, id, deletedAt)
          : [];
      await this.repo.reparentChildren(tx, id, heir);
      await emitDeleteSideEffectEvents(this.eventBus, tx, {
        actorId: user.id,
        taskId: id,
        taskNumber: row.number,
        heirId: heir,
        heirAudience,
        stoppedTimers,
        projects: this.projects,
        children,
      });
      // Удалённая задача не держит открытый раунд сбора (#434): иначе он
      // навсегда блокировал бы публикацию своей кнопки.
      await this.press.cancelForRecord(tx, 'task', id);
      if (this.holders) await this.holders.recompute(tx, id);
      const parentAudience =
        row.parentId && typeof this.repo.parentAudienceIds === 'function'
          ? await this.repo.parentAudienceIds(tx, row.parentId)
          : [];
      await emitTaskDeletedEvent({
        eventBus: this.eventBus,
        projects: this.projects,
        tx,
        actorId: user.id,
        taskId: id,
        row,
        parentAudience,
      });
    });
  }

  async listItem(
    actor: Pick<AuthUser, 'id' | 'permissions'>,
    id: string,
    tx?: TransactionClient,
  ): Promise<TaskListItem> {
    const row = await this.repo.findListRow(id, actor.id, tx);
    const [item] = await withFormulaState(
      this.formulas,
      await this.mapper.toListItems([row], tx, actor),
      { registry: this.customFields, actor, ...(tx ? { tx } : {}) },
    );
    return item!;
  }

  /** Дедуп «В задачу»: одна живая задача на сообщение у постановщика
   *  (у другого сотрудника — своя; чужие задачи не раскрываются — без
   *  оракула существования). Индекс — частичный unique в миграции. */
  private async findBySource(user: AuthUser, messageId: string): Promise<TaskListItem | null> {
    const found = await this.repo.findLiveIdBySource(user.id, messageId);
    return found ? this.listItem(user, found) : null;
  }

  /** Место счётчика новой/меняемой задачи (#630, общая реализация в `task-number-target.ts`). */
  numberTargetFor(
    tx: TransactionClient,
    input: Parameters<typeof taskNumberTarget>[2],
  ): Promise<NumberTarget> {
    return taskNumberTarget({ projects: this.projects, repo: this.repo }, tx, input);
  }
}
