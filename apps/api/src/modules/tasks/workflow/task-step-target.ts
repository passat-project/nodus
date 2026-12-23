import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  customFieldIdOfKey,
  ErrorCode,
  TASK_EVENTS,
  type CustomFieldValue,
  type StepPeople,
  type StepRecordRole,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  ORG_STRUCTURE_READER,
  type OrgStructureReader,
} from '../../../core/ports/org-structure.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import type {
  StepExecutor,
  StepFieldValues,
  StepParticipantsChange,
  WorkflowStepTarget,
} from '../../../core/ports/workflow-step-target.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { audienceIds } from '../access/task-access.js';
import { userIdsOf } from '../access/task-decider-facts.js';
import { RelationsRepository } from '../activity/relations.repository.js';
import { ParticipantsService } from '../participants/participants.service.js';
import {
  ParticipantsRepository,
  type ParticipantRole,
} from '../participants/participants.repository.js';
import { WORKFLOW_PRESS, type WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import { TaskFieldsWriter, type TaskFieldsWrite } from '../tasks/task-fields.writer.js';
import { TaskFormulaService } from '../tasks/task-formula.service.js';
import { filterActiveTaskAudience } from '../tasks/task-project-move.guard.js';
import { TasksRepository } from '../tasks/tasks.repository.js';

/** Актёр системной записи шага (#634): права нажавшего не наследуются —
 *  доменные правила (замки записи, состав секретного проекта) считают его
 *  «никем», а авторство в событиях остаётся за нажавшим. */
function systemActor(by: StepExecutor): { id: string; permissions: readonly string[] } {
  return { id: by.actorId, permissions: [] };
}

/**
 * Цель шагов кнопок для задач (#634, ADR-0037 п.6): шаг каталога пишет поля,
 * меняет состав и связи задачи ОТ ИМЕНИ СИСТЕМЫ. Права нажавшего на задачу не
 * проверяются (шаг выполняет настроенное), но правила данных действуют как у
 * обычной правки: формульная ячейка, замок поля, атрибут не у типа,
 * неактивный сотрудник, состав секретного проекта — `DomainException`,
 * нажатие откатывается целиком. Всё — в переданной транзакции движка;
 * события пишет `EventBus` в ту же tx (отметку источника `via` добавит сам).
 * Регистрируется в реестре целей по статическому `stepRecordKind`
 * (DiscoveryService), как адаптер движка по `workflowCategory`.
 */
@Injectable()
export class TaskStepTarget implements WorkflowStepTarget {
  static readonly stepRecordKind = 'task' as const;
  readonly recordKind = TaskStepTarget.stepRecordKind;

  constructor(
    private readonly tasks: TasksRepository,
    private readonly writer: TaskFieldsWriter,
    private readonly participantsRepo: ParticipantsRepository,
    private readonly participants: ParticipantsService,
    private readonly relations: RelationsRepository,
    @Inject(WORKFLOW_PRESS) private readonly press: WorkflowPress,
    private readonly eventBus: EventBus,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Inject(ORG_STRUCTURE_READER) private readonly org: OrgStructureReader,
    @Optional() private readonly formulas?: TaskFormulaService,
  ) {}

  /** Поля шага — общим писателем правки (#380): замки, проверка типа и
   *  формульных ячеек, события и «Мой план» там же. */
  async writeFields(
    tx: TransactionClient,
    recordId: string,
    values: StepFieldValues,
    by: StepExecutor,
  ): Promise<void> {
    const patch: TaskFieldsWrite = {};
    const fields: string[] = [];
    if (values.deadline !== undefined) {
      patch.deadline = values.deadline;
      fields.push('deadline');
    }
    if (values.priority !== undefined) {
      patch.priority = values.priority;
      fields.push('priority');
    }
    const customFields = values.customFields ?? {};
    if (Object.keys(customFields).length > 0) {
      patch.customFields = customFields as Record<string, CustomFieldValue | null>;
    }
    if (fields.length === 0 && !patch.customFields) return;
    // Замок строки цели до чтения JSONB: защита от lost update при параллельных шагах.
    await this.tasks.lock(tx, recordId);
    const task = await this.tasks.findWithParticipants(recordId, tx);
    const trustedFieldIds =
      values.trustedFieldIds && values.trustedFieldIds.length > 0
        ? new Set(values.trustedFieldIds)
        : undefined;
    const writerOpts = {
      ...(values.allowStageReadOnly ? { stepWrite: true } : {}),
      ...(trustedFieldIds ? { trustedFieldIds } : {}),
    };
    const written = await this.writer.apply(tx, systemActor(by), task, patch, fields, writerOpts);
    if (this.formulas && written.customFieldChanges.length > 0) {
      await this.formulas.recalcOwnAfterValuesChange(
        tx,
        by.actorId,
        recordId,
        written.customFieldChanges.map((change) => change.fieldId),
      );
    }
  }

  /** Ответственный — тем же писателем (событие `task.assigned`, пересборка
   *  «Моего плана»); соисполнители/наблюдатели — tx-вариант
   *  `ParticipantsService.add` без проверки прав `canManageParticipants`. */
  async changeParticipants(
    tx: TransactionClient,
    recordId: string,
    change: StepParticipantsChange,
    by: StepExecutor,
  ): Promise<void> {
    await this.tasks.lock(tx, recordId);
    let task = await this.tasks.findWithParticipants(recordId, tx);
    if (change.assigneeId && change.assigneeId !== task.assigneeId) {
      // Правила данных обычной правки (#1794): сотрудник жив; в закрытом
      // проекте привлекать нового внешнего может только рабочий участник проекта.
      await this.assertActiveUsers([change.assigneeId], tx);
      if (task.projectId) {
        if (this.projects.assertTaskMembersAllowed) {
          await this.projects.assertTaskMembersAllowed(
            systemActor(by),
            task.projectId,
            [change.assigneeId],
            tx,
          );
        } else {
          await this.projects.assertMembersAllowed(task.projectId, [change.assigneeId], tx);
        }
      }
      const previousAssigneeId = task.assigneeId;
      await this.writer.apply(
        tx,
        systemActor(by),
        task,
        { assigneeId: change.assigneeId },
        ['assigneeId'],
        {},
      );
      // Живой состав раунда (#965): прежний ответственный уходит из сбора,
      // новый входит отметкой «ждём», если источник его включает.
      await this.press.syncRemoved(tx, 'task', recordId, [previousAssigneeId], systemActor(by));
      await this.press.syncAdded(tx, 'task', recordId, change.assigneeId);
      task = await this.tasks.findWithParticipants(recordId, tx);
    }
    const wanted: { userId: string; role: ParticipantRole }[] = [
      ...change.coexecutorIds.map((userId) => ({ userId, role: 'coexecutor' as const })),
      ...change.observerIds.map((userId) => ({ userId, role: 'observer' as const })),
    ];
    if (wanted.length === 0) return;
    const userIds = [...new Set(wanted.map((person) => person.userId))];
    await this.assertActiveUsers(userIds, tx);
    if (task.projectId) {
      if (this.projects.assertTaskMembersAllowed) {
        await this.projects.assertTaskMembersAllowed(systemActor(by), task.projectId, userIds, tx);
      } else {
        await this.projects.assertMembersAllowed(task.projectId, userIds, tx);
      }
    }
    const added: { userId: string; role: ParticipantRole }[] = [];
    for (const { userId, role } of wanted) {
      // Ответственный участником не бывает; уже стоящий в этой роли — без
      // изменений (шаг идемпотентен, как и обычное добавление).
      if (userId === task.assigneeId) continue;
      const current = task.participants.find((person) => person.userId === userId);
      if (current?.role === role) continue;
      // Замок состава (#496, Р4) и запрет стадии `readOnlyFields` (#557):
      // закреплённые соисполнители/наблюдатели шагом не меняются — при переводе
      // роли проверяем и новую, и снимаемую `current.role`.
      if (typeof this.participants.assertStageParticipantMutable === 'function') {
        await this.participants.assertStageParticipantMutable(task.stageId, role);
        if (current) {
          await this.participants.assertStageParticipantMutable(task.stageId, current.role);
        }
      }
      await this.participants.assertParticipantLocked(tx, task, role, systemActor(by));
      if (current) {
        await this.participants.assertParticipantLocked(tx, task, current.role, systemActor(by));
      }
      await this.participantsRepo.assignRole(tx, recordId, userId, role);
      // Живой состав раунда (#965): при смене роли убираем из старого источника
      // и добираем в новый, если он его включает.
      if (current) await this.press.syncRemoved(tx, 'task', recordId, [userId], systemActor(by));
      await this.press.syncAdded(tx, 'task', recordId, userId);
      added.push({ userId, role });
    }
    if (added.length === 0) return;
    // Побочные действия ParticipantsService.afterChange: «Мой план»,
    // отметка изменения и событие — состав чата синхронизирует chat.
    const fresh = await this.tasks.findWithParticipants(recordId, tx);
    await this.tasks.touch(tx, recordId);
    const audience = await filterActiveTaskAudience(this.projects, fresh, audienceIds(fresh), tx);
    await this.eventBus.emit(
      tx,
      TASK_EVENTS.PARTICIPANTS_CHANGED,
      {
        taskId: fresh.id,
        number: fresh.number,
        projectId: fresh.projectId ?? null,
        audience,
        title: fresh.title,
        added,
        removed: [],
      },
      { actorId: by.actorId, aggregateType: 'task', aggregateId: fresh.id },
    );
  }

  /** Связь `from → to` (повтор — без изменений и без событий): обе стороны
   *  получают `task.relation_changed` со своей аудиторией, как в
   *  `RelationsService.add`. */
  async link(
    tx: TransactionClient,
    fromId: string,
    toId: string,
    kind: 'relates' | 'blocks' | 'precedes' | 'duplicates',
    by: StepExecutor,
  ): Promise<void> {
    const created = await this.relations.ensure(tx, {
      fromTaskId: fromId,
      toTaskId: toId,
      kind,
      createdBy: by.actorId,
    });
    if (!created) return;
    for (const taskId of [fromId, toId]) {
      // Вторая сторона могла быть удалена (мягко) — её карточку не обновлять.
      const roster = await this.tasks.findLiveRoster(taskId, tx);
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
        { actorId: by.actorId, aggregateType: 'task', aggregateId: roster.id },
      );
    }
  }

  /** Люди источника в контексте задачи: только активные, без дублей, порядок
   *  источника (первый человек — новый ответственный шага). */
  async resolvePeople(
    tx: TransactionClient,
    recordId: string,
    source: StepPeople,
  ): Promise<string[]> {
    if (source.kind === 'users') return this.activeInOrder(source.userIds, tx);
    const task = await this.tasks.findWithParticipants(recordId, tx);
    switch (source.kind) {
      case 'field': {
        const fieldId = customFieldIdOfKey(source.field);
        if (!fieldId) return [];
        const values = task.customFields as Record<string, unknown>;
        return this.activeInOrder(userIdsOf(values[fieldId]), tx);
      }
      case 'record':
        return this.activeInOrder(this.recordPeople(task, source.role), tx);
      case 'project_role': {
        if (!task.projectId) return [];
        const ids = await this.projects.usersWithRoles(task.projectId, [source.role], tx);
        return this.activeInOrder(ids, tx);
      }
      case 'project_type_role': {
        if (!task.projectId) return [];
        const userId = await this.projects.resolveTypeRoleUserId?.(
          task.projectId,
          source.fieldId,
          tx,
        );
        return userId ? this.activeInOrder([userId], tx) : [];
      }
      case 'manager_of': {
        const personId = source.of === 'creator' ? task.creatorId : task.assigneeId;
        const managers = await this.org.managersOf([personId], tx);
        const managerId = managers.get(personId);
        return managerId ? [managerId] : [];
      }
      case 'role': {
        // Роли задачи словаря категории (#463): те же люди, что у «record».
        const byRole: Record<string, StepRecordRole> = {
          creator: 'creator',
          assignee: 'assignee',
          coexecutor: 'coexecutors',
          observer: 'observers',
        };
        const ids = source.roles.flatMap((role) =>
          byRole[role] ? this.recordPeople(task, byRole[role]) : [],
        );
        return this.activeInOrder(ids, tx);
      }
    }
  }

  /** Люди самой записи: постановщик, ответственный и участники в роли. */
  private recordPeople(
    task: {
      creatorId: string;
      assigneeId: string;
      participants: { userId: string; role: string }[];
    },
    role: StepRecordRole,
  ): string[] {
    if (role === 'creator') return [task.creatorId];
    if (role === 'assignee') return [task.assigneeId];
    const wanted = role === 'coexecutors' ? 'coexecutor' : 'observer';
    return task.participants
      .filter((person) => person.role === wanted)
      .map((person) => person.userId);
  }

  /** Неактивный/неизвестный сотрудник — 422, как `TasksService.assertActiveUsers`
   *  в обычном добавлении; чтение — по соединению транзакции (второе
   *  соединение пула внутри tx голодает его, user-profile.port). */
  private async assertActiveUsers(ids: readonly string[], tx: TransactionClient): Promise<void> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return;
    const active = new Set(await this.profiles.filterActiveUserIds(unique, tx));
    const missing = unique.filter((id) => !active.has(id));
    if (missing.length > 0) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Unknown or inactive user', {
        userIds: missing,
      });
    }
  }

  /** Только живые сотрудники, в порядке источника и без дублей: порт отдаёт
   *  активных без гарантий порядка (уволенный шагом не назначается). */
  private async activeInOrder(ids: readonly string[], tx: TransactionClient): Promise<string[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    const active = new Set(await this.profiles.filterActiveUserIds(unique, tx));
    return unique.filter((id) => active.has(id));
  }
}
