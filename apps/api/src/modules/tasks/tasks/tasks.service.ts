/* eslint-disable nodus-internal/max-lines-warn -- создание задачи (#630): место счётчика и запись номеров — одна транзакция */
import { Inject, Injectable } from '@nestjs/common';
import {
  buildCreationLocks,
  effectiveCreationForm,
  ErrorCode,
  TASK_EVENTS,
  type AuthUser,
  type CreateTaskBody,
  type TaskListItem,
} from '@nodus/contracts';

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
import { actorRoles, audienceIds, planHolderIds, taskAccess } from '../access/task-access.js';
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
import { withFormulaState } from './task-formula-state.js';
import { ChecklistRepository } from '../checklist/checklist.repository.js';
import { PersonalBoardsRepository } from '../personal/personal-boards.repository.js';
import { Placements } from '../personal/placements.js';
import { PlacementsRepository } from '../personal/placements.repository.js';
import { TaskDtoMapper } from './task-dto.mapper.js';
import { participantRows } from './task-create.mapper.js';
import { resolveCreateStage } from './task-create.stage.js';
import { createTaskInTx, taskNumberTarget, type TaskCreateDeps, type TaskCreatePlan } from './task-create.tx.js';
import { TasksQueryService } from './tasks-query.service.js';
import { TaskCreatePolicy } from './task-create.policy.js';
import { NUMBER_ISSUE, type NumberIssue } from '../../custom-fields/ports/number-issue.port.js';
import type { NumberTarget } from '../../custom-fields/ports/number-host.port.js';
import { DuplicateTaskSourceError, TasksRepository } from './tasks.repository.js';
import { PressRoundsService } from '../press/press-rounds.service.js';
import { TaskCreationScope } from './task-creation-scope.service.js';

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
    private readonly placementsRepo: PlacementsRepository,
    private readonly boards: PersonalBoardsRepository,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Inject(WORKFLOW_ENGINE) private readonly engine: WorkflowEnginePort,
    private readonly placements: Placements,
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
    private readonly press: PressRoundsService,
    private readonly scope: TaskCreationScope,
  ) {}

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
    // Скрытые значения формы важнее введённого (Р4) — до всех проверок тела.
    let body = await this.policy.withPresets(type, input);
    // Подзадача живёт там же, где родитель: проект и узел структуры
    // наследуются, если вход их не задал (#467). Иначе подзадача молча
    // выпадала из проекта и из дерева.
    if (body.parentId) {
      const parent = await this.assertCanEditParent(user, body.parentId);
      if (!body.projectId && parent.projectId) body = { ...body, projectId: parent.projectId };
      if (!body.nodeId && parent.nodeId) body = { ...body, nodeId: parent.nodeId };
    }
    const assigneeId = body.assigneeId ?? user.id;
    const participants = participantRows(body, user.id, assigneeId);
    await this.assertActiveUsers([assigneeId, ...participants.map((p) => p.userId)]);
    // Привязка к проекту (#52 Р5): видимость проекту актёру, состав
    // секретного (все люди задачи — участники) и не-архивность. Одна точка
    // закрывает и явный ввод, и пресет формы типа (#432).
    if (body.projectId) {
      await this.projects.assertTaskProjectVisible(user, body.projectId);
      await this.projects.assertMembersAllowed(body.projectId, [
        user.id,
        assigneeId,
        ...participants.map((p) => p.userId),
      ]);
    }
    // Узел структуры («+ задача» на узле дерева, #467): только вместе с
    // проектом и только узел этого проекта (порт, 422 без оракула).
    if (body.nodeId) {
      if (!body.projectId) {
        throw new DomainException(ErrorCode.VALIDATION_FAILED, 'nodeId requires projectId', {
          nodeId: body.nodeId,
        });
      }
      await this.projects.assertNodeAllowed(body.projectId, body.nodeId);
    }
    // «Где создаётся» (#665): тип проекта, папка и «без проекта» проверяются
    // ПОСЛЕ наследования проекта/узла от родителя — проверяется фактическое
    // место рождения задачи.
    await this.scope.assertCreate(type, {
      projectId: body.projectId ?? null,
      nodeId: body.nodeId ?? null,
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
    const personalColumn = body.personalStageId
      ? await this.personalColumn(user.id, body.personalStageId)
      : null;
    // Новая задача рождается только в открытой стадии, колонка «Моего плана»
    // задаёт цель, но не обходит условия кнопки (#402, security-гейт #37) —
    // разрешение стадии — `task-create.stage.ts`.
    const { initial, requested, targetIsInitial } = resolveCreateStage(
      workflowStages,
      personalColumn,
      body.stageId,
    );
    const holders = planHolderIds({ creatorId: user.id, assigneeId, participants });
    await this.placements.prepare(holders);
    // Замки окна создания (#496, Р4): «Закрепить после создания» ставится в
    // строку той же транзакцией, что и сама задача. Ключи проверены
    // публикацией формы; снять замок может только правка с причиной.
    const fieldLocks = buildCreationLocks(
      effectiveCreationForm(type.creationForm, type.category),
      user.id,
      new Date().toISOString(),
    );

    // Ядро создания — одно на все двери (#436): обычное создание и шаг
    // «Создать задачи по шаблону» пишут задачу одним порядком.
    const createDeps: TaskCreateDeps = {
      repo: this.repo,
      checklist: this.checklist,
      placements: this.placements,
      placementsRepo: this.placementsRepo,
      registry: this.customFields,
      numbers: this.numberIssue,
      press: this.press,
      projects: this.projects,
      policy: this.policy,
      engine: this.engine,
      events: this.eventBus,
    };
    const plan: TaskCreatePlan = {
      authorId: user.id,
      actor: user,
      type,
      body,
      assigneeId,
      participants,
      holders,
      fieldLocks,
      initial,
      requested,
      targetIsInitial,
      personalColumn,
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
      await this.repo.softDelete(tx, id, new Date());
      await this.repo.reparentChildren(tx, id, heir);
      await this.placementsRepo.removeAllForTask(tx, id);
      // Удалённая задача не держит открытый раунд сбора (#434): иначе он
      // навсегда блокировал бы публикацию своей кнопки.
      await this.press.cancelForTask(tx, id);
      await this.eventBus.emit(
        tx,
        TASK_EVENTS.DELETED,
        // projectId — пересчёт участия «из задач» (Р2): событие удаления
        // снимает строки task-источника. nodeId/parentId — формулы-агрегаты
        // папки и подзадач (#632): состав выборок изменился.
        {
          taskId: id,
          number: row.number,
          audience: audienceIds(row),
          projectId: row.projectId,
          nodeId: row.nodeId,
          parentId: row.parentId,
        },
        { actorId: user.id, aggregateType: 'task', aggregateId: id },
      );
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

  private async personalColumn(userId: string, stageId: string) {
    const column = await this.boards.findColumn(userId, stageId);
    if (!column) throw DomainException.notFound('Stage not found');
    return column;
  }

  async placeInColumn(tx: TransactionClient, taskId: string, userId: string, stageId: string) {
    const sortOrder = await this.placements.topKey(tx, userId, stageId);
    await this.placementsRepo.move(tx, { taskId, userId, stageId, sortOrder });
  }

  /** Дедуп «В задачу»: одна живая задача на сообщение у постановщика
   *  (у другого сотрудника — своя; чужие задачи не раскрываются — без
   *  оракула существования). Индекс — частичный unique в миграции. */
  private async findBySource(user: AuthUser, messageId: string): Promise<TaskListItem | null> {
    const found = await this.repo.findLiveIdBySource(user.id, messageId);
    return found ? this.listItem(user, found) : null;
  }

  /** Место счётчика новой/меняемой задачи (#630): папки снаружи, проект,
   *  родитель, значения источников. Реализация — общая с шагом «Создать
   *  задачи по шаблону» (#436), `task-create.tx.ts`. */
  numberTargetFor(
    tx: TransactionClient,
    input: {
      typeId: string;
      nodeId: string | null;
      projectId: string | null;
      parentId: string | null;
      customFields: Record<string, unknown>;
    },
  ): Promise<NumberTarget> {
    return taskNumberTarget({ projects: this.projects, repo: this.repo }, tx, input);
  }
}
