import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  customFieldIdOfKey,
  isFinalState,
  pressEntryResultOf,
  ui,
  type AuthUser,
  type PressSource,
  type TransitionForm,
  type TransitionFormInput,
  type WorkflowActorRole,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import type {
  PressHostEvents,
  PressHostReasons,
  PressRecord,
  PressSubmitEffects,
  WorkflowPressHost,
} from '../../../core/ports/workflow-press-host.port.js';
import { CHAT_MESSAGE_ACCESS, type ChatMessageAccess } from '../../chat/message-access.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import {
  PROJECT_CHAT_READER,
  PROJECT_READER,
  type ProjectChatReader,
  type ProjectReader,
} from '../../projects/ports/project-reader.port.js';
import {
  actorRoles,
  audienceIds,
  buildTaskAccessOptions,
  taskAccess,
} from '../access/task-access.js';
import { TaskProjectRights } from '../access/task-project-rights.js';
import { TasksRepository } from '../tasks/tasks.repository.js';
import { TimeService } from '../time/time.service.js';
import { TaskPressEvents } from './task-press-events.js';
import { TaskPressHostRepository } from './task-press-host.repository.js';

type TaskRow = Awaited<ReturnType<TasksRepository['findWithParticipants']>>;

/**
 * Хост сбора отметок категории `task` (#463): всё задачное, что нужно циклу
 * движка «Процессов», — канонический порядок блокировок (проект → задача),
 * право управлять сбором, роли и видимость задачи, личные эффекты сдачи
 * (время участника, проверка сообщений итога) и события `task.press_*`
 * (`TaskPressEvents`). Регистрируется DiscoveryService по `pressCategory`.
 */
@Injectable()
export class TaskPressHost implements WorkflowPressHost {
  static readonly pressCategory = 'task';
  readonly category = TaskPressHost.pressCategory;
  readonly events: PressHostEvents;
  readonly reasons: PressHostReasons = {
    excluded: ui.tasks.press.excludedReason,
    returned: ui.tasks.press.returnedReason,
    deactivated: ui.tasks.press.deactivatedReason,
    quorumAfterRemoval: ui.tasks.press.quorumAfterRemovalReason,
    gateLabels: ui.tasks.gate as Record<string, string>,
  };

  private readonly logger = new Logger(TaskPressHost.name);

  constructor(
    private readonly tasks: TasksRepository,
    private readonly hostRepo: TaskPressHostRepository,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    private readonly time: TimeService,
    @Inject(CHAT_MESSAGE_ACCESS) private readonly messages: ChatMessageAccess,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields: CustomFieldRegistry,
    @Inject(USER_PROFILE_READER) private readonly users: UserProfileReader,
    @Inject(PROJECT_CHAT_READER) private readonly projectChat: ProjectChatReader,
    events: TaskPressEvents,
    @Optional() private readonly projectRights?: TaskProjectRights,
  ) {
    this.events = events;
  }

  /** Единый порядок блокировок (#434, В6; #541, W3-09): проект → задача. Если
   *  проект задачи сменился между предварительным чтением и локом задачи — 409 retry. */
  async lockForPress(tx: TransactionClient, recordId: string): Promise<PressRecord> {
    const preliminary = await this.tasks.findWithParticipants(recordId, tx);
    if (preliminary.projectId) await this.projects.lockProject(tx, preliminary.projectId);
    await this.tasks.lock(tx, recordId);
    const fresh = await this.tasks.findWithParticipants(recordId, tx);
    if (fresh.projectId !== preliminary.projectId && fresh.projectId !== null) {
      throw DomainException.conflict('Task project changed, retry');
    }
    return recordOf(fresh);
  }

  async record(tx: TransactionClient, recordId: string): Promise<PressRecord | null> {
    const task = await this.tasks.findPressRecord(recordId, tx);
    return task ? recordOf(task) : null;
  }

  async canManage(tx: TransactionClient, record: PressRecord, user: AuthUser): Promise<boolean> {
    const task = await this.tasks.findWithParticipants(record.id, tx);
    const baseRoles = actorRoles(task, user.id);
    const roles = this.projectRights
      ? await this.projectRights.supplement(baseRoles, user.id, task.projectId, tx)
      : baseRoles;
    const accessOpts =
      typeof this.projectRights?.accessOptions === 'function'
        ? await this.projectRights.accessOptions(user, task, undefined, tx)
        : buildTaskAccessOptions(task);
    const access = taskAccess(roles, user.permissions, accessOpts);
    // Управлять раундом сбора отметок (возврат/исключение) может владелец (`canEdit`)
    // либо ответственный активной задачи, но НЕ соисполнитель (иначе соисполнитель
    // мог бы исключить других участников сбора и обойти кворум, #1961).
    return access.canEdit || (!isFinalState(task.systemState) && roles.has('assignee'));
  }

  async sourcePeople(
    tx: TransactionClient,
    record: PressRecord,
    source: PressSource,
  ): Promise<string[] | null> {
    const task = await this.tasks.findWithParticipants(record.id, tx);
    switch (source.kind) {
      case 'coexecutors':
        return this.activeRoleIds(tx, task, ['coexecutor']);
      case 'assignee_and_coexecutors':
        return this.filterActivePreservingOrder(tx, [
          task.assigneeId,
          ...this.roleIds(task, ['coexecutor']),
        ]);
      case 'role':
        return this.activeRoleIds(tx, task, source.roles);
      case 'field':
        return this.fieldIds(tx, task, source.field);
      // «Сотрудники» и «Все сотрудники» — общие источники движка: порядок
      // списка и штат он разворачивает сам (профили — core-порт).
      case 'employees':
      case 'all_employees':
        return null;
    }
  }

  /** Явные источники не должны притягивать людей, которые не видят задачу:
   *  секретный проект — только участники проекта (чтение внутри `tx`, fail-closed, W3-17),
   *  конфиденциальная задача — только её роли. */
  async visibleOnly(
    tx: TransactionClient,
    record: PressRecord,
    userIds: string[],
  ): Promise<string[]> {
    if (userIds.length === 0) return userIds;
    const task = await this.tasks.findWithParticipants(record.id, tx);
    const taskRoles = new Set(audienceIds(task));
    let allowed = userIds;
    // Конфиденциальная задача (#461): только её роли — и на проекте, и без.
    if (task.confidential) {
      allowed = allowed.filter((id) => taskRoles.has(id));
    }
    if (task.projectId) {
      const visibility = await this.projects.visibilityOf(task.projectId, tx);
      if (visibility === 'secret') {
        // Секретный проект: только реальные участники проекта в текущей транзакции (W3-17).
        const roster = await this.projectChat.roster(task.projectId, tx);
        const members = new Set(roster?.memberIds ?? []);
        allowed = allowed.filter((id) => members.has(id));
      } else if (visibility !== 'open') {
        // Fail-closed: недоступный проект не пропускает посторонних в сбор.
        allowed = [];
      }
    }
    if (allowed.length !== userIds.length) {
      this.logger.warn(
        `Сбор: ${userIds.length - allowed.length} участников вне видимости задачи ${task.id} пропущены`,
      );
    }
    return allowed;
  }

  liveIdsInStages(workflowId: string, stageIds: readonly string[]): Promise<string[]> {
    return this.tasks.liveIdsInStages(workflowId, stageIds);
  }

  openTransitionIdsForWorkflow(workflowId: string, tx?: TransactionClient): Promise<string[]> {
    return this.hostRepo.openTransitionIdsForWorkflow(workflowId, tx);
  }

  openRecordsForWorkflow(
    workflowId: string,
    tx?: TransactionClient,
  ): Promise<{ transitionId: string; number: number; title: string }[]> {
    return this.hostRepo.openRecordsForWorkflow(workflowId, tx);
  }

  /** Сдача отметки: время участника пишется его записью, итог проверяет
   *  сообщения беседы задачи (чужие/удалённые — 404 без оракула, как в
   *  каноническом окне перехода: id из тела не доверяем, #434, security). */
  async submitEffects(
    tx: TransactionClient,
    record: PressRecord,
    user: AuthUser,
    input: TransitionFormInput,
    form: TransitionForm,
    existingTimeEntryId?: string | null,
  ): Promise<PressSubmitEffects> {
    const task = await this.tasks.findWithParticipants(record.id, tx);
    const hasTimeSection = form.sections.some((section) => section.kind === 'time');
    let timeEntryId: string | null = existingTimeEntryId ?? null;
    if (input.time && hasTimeSection) {
      // При пересдаче после возврата (`returned`) заменяем прежнюю запись времени,
      // чтобы не удваивать списанные трудозатраты (W3-16).
      if (existingTimeEntryId) {
        await this.time.removeInTx(tx, user.id, existingTimeEntryId);
      }
      const timeEntry = await this.time.addManualInTx(
        tx,
        user.id,
        { id: task.id, projectId: task.projectId },
        input.time,
      );
      timeEntryId = timeEntry.id;
    }
    const result = pressEntryResultOf(input);
    let fileCount: number | null = null;
    if (result.messageIds.length > 0 || result.attachmentIds.length > 0) {
      const snaps = await this.messages.taskMessages(task.id, result.messageIds, user.id, tx);
      if (snaps.length !== result.messageIds.length) {
        throw DomainException.notFound('Message not found');
      }
      // Файл итога — вложение выбранного сообщения (#965).
      const allowed = new Set(snaps.flatMap((snap) => snap.attachmentIds ?? []));
      if (result.attachmentIds.some((id) => !allowed.has(id))) {
        throw DomainException.notFound('Attachment not found');
      }
      // Выбор по файлам — внутри сообщения; сообщение без явного выбора
      // отдаёт все свои вложения (старые ревизии, перенос целиком).
      const selected = new Set(result.attachmentIds);
      fileCount = snaps.reduce((sum, snap) => {
        const chosen = (snap.attachmentIds ?? []).filter((id) => selected.has(id)).length;
        return sum + (chosen > 0 ? chosen : snap.attachmentCount);
      }, 0);
    }
    return { timeEntryId, fileCount };
  }

  /** Отзыв отметки снимает запись времени участника. */
  async withdrawEffects(
    tx: TransactionClient,
    _record: PressRecord,
    user: AuthUser,
    entry: { timeEntryId: string | null },
  ): Promise<void> {
    if (entry.timeEntryId) await this.time.removeInTx(tx, user.id, entry.timeEntryId);
  }

  /** Действующие сотрудники по ролям задачи с сохранением порядка (W3-16). */
  private activeRoleIds(
    tx: TransactionClient,
    task: TaskRow,
    roles: readonly WorkflowActorRole[],
  ): Promise<string[]> {
    return this.filterActivePreservingOrder(tx, this.roleIds(task, roles));
  }

  /** Оставляет только активных сотрудников в исходном порядке без дублей (W3-16). */
  private async filterActivePreservingOrder(
    tx: TransactionClient,
    ids: readonly string[],
  ): Promise<string[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    const active = new Set(await this.users.filterActiveUserIds(unique, tx));
    return unique.filter((id) => active.has(id));
  }

  private roleIds(task: TaskRow, roles: readonly WorkflowActorRole[]): string[] {
    const ids: string[] = [];
    if (roles.includes('creator')) ids.push(task.creatorId);
    if (roles.includes('assignee')) ids.push(task.assigneeId);
    for (const participant of task.participants) {
      if (roles.includes(participant.role as WorkflowActorRole)) ids.push(participant.userId);
    }
    return ids;
  }

  /** Действующие из поля «Сотрудник»/«Сотрудники» с сохранением порядка. */
  private async fieldIds(
    tx: TransactionClient,
    task: TaskRow,
    fieldKey: string,
  ): Promise<string[]> {
    const fieldId = customFieldIdOfKey(fieldKey);
    if (fieldId === null) return [];
    const definitions = await this.customFields.definitions(
      { target: { kind: 'process_type', id: task.typeId } },
      tx,
    );
    const definition = definitions.find((item) => item.id === fieldId);
    if (!definition || definition.type !== 'user') return [];
    const raw = (task.customFields as Record<string, unknown>)[fieldId];
    const ids = Array.isArray(raw)
      ? raw.filter((value): value is string => typeof value === 'string')
      : typeof raw === 'string'
        ? [raw]
        : [];
    const active = new Set(await this.users.filterActiveUserIds(ids, tx));
    return ids.filter((id) => active.has(id));
  }
}

/** Строка задачи → запись сбора (движок не знает остальных полей). */
function recordOf(task: TaskRow): PressRecord {
  const creatorIncludedExplicitly = task.participants.some(
    (participant) => participant.userId === task.creatorId && participant.role === 'coexecutor',
  );
  return {
    id: task.id,
    stageId: task.stageId,
    workflowId: task.workflowId,
    typeId: task.typeId,
    projectId: task.projectId,
    creatorId: task.creatorId,
    systemState: task.systemState,
    ...(creatorIncludedExplicitly ? { creatorIncludedExplicitly: true } : {}),
  };
}
