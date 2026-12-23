import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  effectiveTaskCreationForm,
  ErrorCode,
  fieldLocksAfterChange,
  fieldLocksOf,
  lockActorOf,
  lockDenialOf,
  participantLockKey,
  requiredCreateKeys,
  TASK_EVENTS,
  type AuthUser,
  type TaskDetail,
  type TaskParticipantAddBody,
} from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { actorRoles, audienceIds, taskAccess } from '../access/task-access.js';
import { TasksQueryService } from '../tasks/tasks-query.service.js';
import { TasksRepository } from '../tasks/tasks.repository.js';
import { TasksService } from '../tasks/tasks.service.js';
import { WORKFLOW_PRESS, type WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import { TaskHoldersService } from '../holders/task-holders.service.js';
import { ParticipantsRepository } from './participants.repository.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';

/**
 * Соисполнители и наблюдатели (мини-спека #37): менять — постановщик,
 * ответственный, task.manage_any; наблюдатель снимает себя сам. Новый
 * наблюдатель — без звука. Состав чата задачи синхронизирует модуль chat по
 * событию task.participants_changed (#252). Ответственный участником не
 * бывает; постановщик — только соисполнителем (так он может писать время,
 * как при создании задачи), наблюдателем — нет: он и так видит задачу.
 */
@Injectable()
export class ParticipantsService {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly query: TasksQueryService,
    private readonly tasks: TasksService,
    private readonly tasksRepo: TasksRepository,
    private readonly repo: ParticipantsRepository,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(WORKFLOW_PRESS) private readonly press: WorkflowPress,
    @Optional() private readonly holders?: TaskHoldersService,
  ) {}

  async add(user: AuthUser, taskId: string, body: TaskParticipantAddBody): Promise<TaskDetail> {
    const row = await this.query.visibleRow(user, taskId);
    if (!taskAccess(actorRoles(row, user.id), user.permissions).canManageParticipants) {
      throw DomainException.forbidden('Participants change not allowed');
    }
    if (body.userId === row.assigneeId) {
      throw DomainException.conflict('Assignee is already on the task');
    }
    if (body.userId === row.creatorId && body.role === 'observer') {
      throw DomainException.conflict('Creator is already on the task');
    }
    await this.tasks.assertActiveUsers([body.userId]);
    // Секретный проект: в задачу нельзя добавить никого (даже наблюдателем),
    // кто не состоит в проекте (вердикт 29.10, Р5).
    if (row.projectId) {
      await this.projects.assertMembersAllowed(row.projectId, [body.userId]);
    }
    await this.txRunner.run(async (tx) => {
      // Единый порядок блокировок (#541, security): проект → задача.
      // Обратный порядок с правкой задачи давал deadlock 40P01.
      if (row.projectId) await this.projects.lockProject(tx, row.projectId);
      // Замок строки — до чтения карты замков: параллельный переход с
      // «Закрепить после нажатия» не должен потеряться (security #496).
      await this.tasksRepo.lock(tx, taskId);
      const fresh = await this.tasksRepo.findWithParticipants(taskId, tx);
      if (fresh.projectId !== row.projectId) {
        throw DomainException.conflict('Task project changed, retry');
      }
      // Состав проекта — под локом его строки (#541): участник не окажется
      // вне секретного проекта, пока тот переключается.
      if (fresh.projectId) {
        await this.projects.assertMembersAllowed(fresh.projectId, [body.userId]);
      }
      // Смена роли участника при открытом раунде — это снятие/добавление:
      // состав раунда синхронизируется с составом задачи, а не блокирует
      // изменение карточки (#965). Повторное добавление в ту же роль — no-op
      // без лишней записи истории и повторного уведомления (#440, security).
      const currentRole = fresh.participants.find((p) => p.userId === body.userId)?.role;
      if (currentRole === body.role) return;
      // Поле «Соисполнители»/«Наблюдатели» может быть заморожено на текущей стадии (#557):
      // при переводе участника между ролями проверяем и новую, и снимаемую `currentRole`.
      await this.assertStageParticipantMutable(fresh.stageId, body.role);
      if (currentRole && currentRole !== body.role) {
        await this.assertStageParticipantMutable(fresh.stageId, currentRole);
      }
      // Замок записи (#496, Р4): закреплённые «Соисполнители»/«Наблюдатели»
      // меняет только постановщик (или task.edit_locked) с причиной.
      await this.assertParticipantLocked(tx, fresh, body.role, user, body.lockReason);
      if (currentRole && currentRole !== body.role) {
        await this.assertParticipantLocked(tx, fresh, currentRole, user, body.lockReason);
      }
      await this.repo.assignRole(tx, taskId, body.userId, body.role);
      if (currentRole && currentRole !== body.role) {
        // Нельзя перевести последнего обязательного участника в другую роль (#432, #1808).
        await this.assertRequiredKept(
          tx,
          fresh.typeId,
          taskId,
          currentRole as 'coexecutor' | 'observer',
          fresh.creationBranchId,
        );
        await this.press.syncRemoved(tx, 'task', taskId, [body.userId], user);
      }
      // Открытый раунд сбора (#434): добавленный участник входит в снимок
      // отметкой «ждём», если источник кнопки его теперь включает.
      await this.press.syncAdded(tx, 'task', taskId, body.userId);
      await this.afterChange(
        tx,
        user.id,
        taskId,
        [{ userId: body.userId, role: body.role }],
        [],
        body.lockReason,
      );
    });
    return this.query.detail(user, taskId);
  }

  async remove(
    user: AuthUser,
    taskId: string,
    userId: string,
    lockReason?: string,
  ): Promise<TaskDetail | null> {
    const row = await this.query.visibleRow(user, taskId);
    const manager = taskAccess(actorRoles(row, user.id), user.permissions).canManageParticipants;
    // Самоснятие — только наблюдателю; соисполнителя снимает постановщик/
    // ответственный (спека #37).
    const selfObserver = userId === user.id && !manager;
    if (userId !== user.id && !manager) {
      throw DomainException.forbidden('Participants change not allowed');
    }
    await this.txRunner.run(async (tx) => {
      // Единый порядок блокировок (#541): проект → задача.
      if (row.projectId) await this.projects.lockProject(tx, row.projectId);
      // Замок строки — как у писателя полей и движка переходов: карта
      // замков читается и пишется только под ним (security #496).
      await this.tasksRepo.lock(tx, taskId);
      const fresh = await this.tasksRepo.findWithParticipants(taskId, tx);
      if (fresh.projectId !== row.projectId) {
        throw DomainException.conflict('Task project changed, retry');
      }
      const role = selfObserver
        ? 'observer'
        : (fresh.participants.find((p) => p.userId === userId)?.role as
            'coexecutor' | 'observer' | undefined);
      await this.assertStageParticipantMutable(fresh.stageId, role);
      // Замок записи (#496, Р4): снятие закреплённых участников — с причиной.
      await this.assertParticipantLocked(tx, fresh, role, user, lockReason);
      const count = await this.repo.remove(
        tx,
        taskId,
        userId,
        selfObserver ? 'observer' : undefined,
      );
      if (count === 0 && selfObserver) {
        throw DomainException.forbidden('Only observer can leave the task');
      }
      // Как у чек-листа и связей: снимать некого — 404, а не тихий успех.
      if (count === 0) throw DomainException.notFound('Participant not found');
      // Обязательные при создании участники (#432, Р5; с учётом ветки старта #1808):
      // снятие последнего соисполнителя/наблюдателя запрещено — форма требует хотя бы одного.
      await this.assertRequiredKept(tx, row.typeId, taskId, role, fresh.creationBranchId);
      // Открытый раунд: снятый уходит из кворума, не сохраняя доступ к
      // карточке через участие в сборе (#965).
      await this.press.syncRemoved(tx, 'task', taskId, [userId], user);
      await this.afterChange(tx, user.id, taskId, [], [userId], lockReason);
    });
    // Снявший себя наблюдатель может потерять видимость — тогда ответ пустой.
    return this.query.detail(user, taskId).catch(() => null);
  }

  /**
   * Замок состава (#496, Р4): закреплённые «Соисполнители»/«Наблюдатели»
   * меняет только постановщик (или `task.edit_locked`) с причиной 3..500;
   * успешная правка пишет `lastChange`. Роль неизвестна (снимают не
   * участника) — замка нет, ответит 404.
   *
   * Публичный: им же пользуется шаг кнопки (#634) — системная запись не
   * обходит замок состава, хотя права нажавшего не наследует.
   */
  async assertParticipantLocked(
    tx: TransactionClient,
    task: { id: string; creatorId: string; fieldLocks: unknown },
    role: string | undefined,
    user: { id: string; permissions: readonly string[] },
    reason?: string,
  ): Promise<void> {
    if (role !== 'coexecutor' && role !== 'observer') return;
    const key = participantLockKey(role);
    const locks = fieldLocksOf(task.fieldLocks);
    const denial = lockDenialOf(locks, [key], lockActorOf(user, task.creatorId), reason);
    if (denial) {
      throw new DomainException(ErrorCode.FIELD_LOCKED, 'Field is locked', denial, 422);
    }
    if (locks[key] === undefined) return;
    const next = fieldLocksAfterChange(locks, [key], {
      at: new Date().toISOString(),
      by: user.id,
      reason: reason ?? '',
    });
    if (next !== locks) await this.tasksRepo.updateFields(tx, task.id, { fieldLocks: next });
  }

  /**
   * Запрещает изменение соисполнителей/наблюдателей, если ключ в `readOnlyFields` стадии (#557).
   * Публичный: используется и шагом `set_participants` (`TaskStepTarget`) для соблюдения запрета стадии.
   */
  async assertStageParticipantMutable(stageId: string, role: string | undefined): Promise<void> {
    if (role !== 'coexecutor' && role !== 'observer') return;
    if (typeof this.catalog.stagesByIds !== 'function') return;
    const key = participantLockKey(role);
    const [stage] = await this.catalog.stagesByIds([stageId]);
    if (stage?.readOnlyFields?.includes(key)) {
      throw new DomainException(
        ErrorCode.STAGE_FIELD_READ_ONLY,
        'Field is read-only on the current stage',
        { fields: [key] },
        422,
      );
    }
  }

  /** Последний обязательный участник не снимается (#432, Р5; форма ветки старта #1808 Р6). */
  private async assertRequiredKept(
    tx: TransactionClient,
    typeId: string,
    taskId: string,
    role: 'coexecutor' | 'observer' | undefined,
    creationBranchId?: string | null,
  ): Promise<void> {
    const key = role === 'coexecutor' ? 'coexecutors' : role === 'observer' ? 'observers' : null;
    if (!key) return;
    const type = await this.catalog.typeById(typeId);
    if (!type) return;
    const required = requiredCreateKeys(effectiveTaskCreationForm(type, creationBranchId));
    if (!required.includes(key)) return;
    if ((await this.repo.countRole(tx, taskId, role!)) > 0) return;
    throw new DomainException(
      ErrorCode.PROCESS_TYPE_FIELDS_REQUIRED,
      'Required participant cannot be removed',
      { typeId, fields: [key], reason: 'clear' },
    );
  }

  private async afterChange(
    tx: TransactionClient,
    actorId: string,
    taskId: string,
    added: { userId: string; role: string }[],
    removed: string[],
    lockReason?: string,
  ): Promise<void> {
    const task = await this.tasksRepo.findWithParticipants(taskId, tx);
    await this.tasksRepo.touch(tx, taskId);
    if (this.holders) await this.holders.recompute(tx, taskId);
    await this.eventBus.emit(
      tx,
      TASK_EVENTS.PARTICIPANTS_CHANGED,
      {
        taskId,
        number: task.number,
        projectId: task.projectId ?? null,
        audience: audienceIds(task, removed),
        title: task.title,
        added,
        removed,
        // Причина правки закреплённого состава (#496, Р4) — история/аудит.
        ...(lockReason !== undefined ? { lockReason } : {}),
      },
      { actorId, aggregateType: 'task', aggregateId: taskId },
    );
  }
}
