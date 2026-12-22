import { Inject, Injectable, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  TASK_EVENTS,
  ui,
  type DomainEvent,
  type SystemFieldChangeItem,
  type TaskAssignedPayload,
  type TaskAttachmentAddedPayload,
  type TaskAttachmentRemovedPayload,
  type TaskDeadlineSoonPayload,
  type TaskOverduePayload,
  type TaskParticipantsChangedPayload,
  type TaskStageChangedPayload,
  type TaskTypeChangedPayload,
  type TaskUpdatedPayload,
} from '@nodus/contracts';

import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import { TaskChatService } from '../task-chat/task-chat.service.js';
import {
  resolveInlineUserNames,
  shortUserName,
  truncateInline,
} from './system-field-labels.helper.js';
import { SystemMessageService } from './system-message.service.js';
import { buildTaskUpdatedFieldItems } from './task-project-fields.helper.js';
import {
  handleTaskAttachmentAdded,
  handleTaskAttachmentRemoved,
} from './task-system-attachments.helper.js';

/** Поля `task.updated`, которые попадают в системный лог чата задачи. */
const TASK_RESULT_SET_PAYLOAD = (raw: Record<string, unknown>) => ({
  taskId: typeof raw.taskId === 'string' ? raw.taskId : null,
  fromTransition: raw.fromTransition === true,
  excerpt: typeof raw.excerpt === 'string' ? raw.excerpt : undefined,
});

/**
 * Обработчик системных сообщений чата задачи (`type = 'task'`, #733):
 * смена статуса без причины/итога, смена ответственного, участники,
 * значимые поля и кастомные атрибуты (в т.ч. с причиной замка),
 * однократное напоминание за 1 рабочий день (`task_deadline_soon`, #1676),
 * однократная просрочка, ручная отметка результата и смена типа.
 *
 * НЕ пишет: «создал задачу», чек-лист, учёт времени,
 * связи подзадач, формульные пересчёты (`formulaWrite`), миграцию маршрута
 * (`workflow_migration`) и тихое добавление наблюдателей (`silent`).
 */
@Injectable()
export class TaskSystemMessagesHandler {
  static readonly eventTypes = [
    TASK_EVENTS.STAGE_CHANGED,
    TASK_EVENTS.ASSIGNED,
    TASK_EVENTS.PARTICIPANTS_CHANGED,
    TASK_EVENTS.UPDATED,
    TASK_EVENTS.DEADLINE_SOON,
    TASK_EVENTS.OVERDUE,
    TASK_EVENTS.RESULT_SET,
    TASK_EVENTS.TYPE_CHANGED,
    TASK_EVENTS.ATTACHMENT_ADDED,
    TASK_EVENTS.ATTACHMENT_REMOVED,
  ] as const;

  constructor(
    private readonly systemMessages: SystemMessageService,
    private readonly taskChat: TaskChatService,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
    @Optional() private readonly moduleRef?: ModuleRef,
    @Optional() private readonly registryOverride?: CustomFieldRegistry,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const taskId = typeof event.payload.taskId === 'string' ? event.payload.taskId : null;
    if (!taskId) return;

    switch (event.type) {
      case TASK_EVENTS.STAGE_CHANGED:
        await this.onStageChanged(taskId, event as DomainEvent<TaskStageChangedPayload>);
        return;
      case TASK_EVENTS.ASSIGNED:
        await this.onAssigned(taskId, event as DomainEvent<TaskAssignedPayload>);
        return;
      case TASK_EVENTS.PARTICIPANTS_CHANGED:
        await this.onParticipantsChanged(
          taskId,
          event as DomainEvent<TaskParticipantsChangedPayload>,
        );
        return;
      case TASK_EVENTS.UPDATED:
        await this.onUpdated(taskId, event as DomainEvent<TaskUpdatedPayload>);
        return;
      case TASK_EVENTS.DEADLINE_SOON:
        await this.onDeadlineSoon(taskId, event as DomainEvent<TaskDeadlineSoonPayload>);
        return;
      case TASK_EVENTS.OVERDUE:
        await this.onOverdue(taskId, event as DomainEvent<TaskOverduePayload>);
        return;
      case TASK_EVENTS.RESULT_SET:
        await this.onResultSet(taskId, event);
        return;
      case TASK_EVENTS.TYPE_CHANGED:
        await this.onTypeChanged(taskId, event as DomainEvent<TaskTypeChangedPayload>);
        return;
      case TASK_EVENTS.ATTACHMENT_ADDED:
        await handleTaskAttachmentAdded(taskId, event as DomainEvent<TaskAttachmentAddedPayload>, {
          taskChat: this.taskChat,
          systemMessages: this.systemMessages,
        });
        return;
      case TASK_EVENTS.ATTACHMENT_REMOVED:
        await handleTaskAttachmentRemoved(
          taskId,
          event as DomainEvent<TaskAttachmentRemovedPayload>,
          { taskChat: this.taskChat, systemMessages: this.systemMessages },
        );
        return;
    }
  }

  private async onStageChanged(
    taskId: string,
    event: DomainEvent<TaskStageChangedPayload>,
  ): Promise<void> {
    const p = event.payload;
    if (p.cause === 'workflow_migration') return;
    // Переходы с причиной или итогом уже пишет `TaskTransitionBlockService` как `task_transition`.
    if (p.recordId && event.actorId && (p.comment || p.result)) return;
    const conversationId = await this.taskChat.sync(taskId, event.actorId);
    if (!conversationId) return;
    const automatic = !event.actorId;
    await this.systemMessages.post({
      conversationId,
      eventId: event.id,
      actorId: event.actorId,
      block: {
        kind: 'system',
        event: 'stage_changed',
        entity: 'task',
        ...(p.transitionName ? { transitionName: p.transitionName } : {}),
        ...(p.fromStageName ? { fromStageName: p.fromStageName } : {}),
        toStageName: p.toStageName,
        ...(automatic ? { automatic: true, systemActor: true } : {}),
      },
    });
  }

  private async onAssigned(taskId: string, event: DomainEvent<TaskAssignedPayload>): Promise<void> {
    if (!event.actorId) return;
    const p = event.payload;
    if (p.previousAssigneeId === p.assigneeId) return;
    const conversationId = await this.taskChat.sync(taskId, event.actorId);
    if (!conversationId) return;
    const ids = [p.assigneeId, ...(p.previousAssigneeId ? [p.previousAssigneeId] : [])];
    const refs = await this.userProfiles.findRefs(ids);
    const byId = new Map(refs.map((r) => [r.id, shortUserName(r.displayName)]));
    const toName = byId.get(p.assigneeId) ?? 'Сотрудник';
    const fromName = p.previousAssigneeId ? (byId.get(p.previousAssigneeId) ?? null) : null;
    await this.systemMessages.post({
      conversationId,
      eventId: event.id,
      actorId: event.actorId,
      block: {
        kind: 'system',
        event: 'assignee_changed',
        ...(fromName ? { fromName } : {}),
        toName,
      },
    });
  }

  private async onParticipantsChanged(
    taskId: string,
    event: DomainEvent<TaskParticipantsChangedPayload>,
  ): Promise<void> {
    const p = event.payload;
    if (!event.actorId || p.silent) return;
    // Защитный разбор массивов на случай неполного или исторического payload в outbox (#1711).
    const added = Array.isArray(p.added) ? p.added : [];
    const removed = Array.isArray(p.removed) ? p.removed : [];
    if (added.length === 0 && removed.length === 0) return;
    const conversationId = await this.taskChat.sync(taskId, event.actorId);
    if (!conversationId) return;

    const roles = ui.chat.systemMessage.roleLabels;
    const coexecutors = added.filter((a) => a.role === 'coexecutor').map((a) => a.userId);
    const observers = added.filter((a) => a.role === 'observer').map((a) => a.userId);
    const groups: Array<{
      suffix: string;
      action: 'added' | 'removed';
      ids: string[];
      role?: string;
    }> = [];
    if (coexecutors.length > 0) {
      groups.push({ suffix: 'add-co', action: 'added', ids: coexecutors, role: roles.coexecutor });
    }
    if (observers.length > 0) {
      groups.push({ suffix: 'add-obs', action: 'added', ids: observers, role: roles.observer });
    }
    if (removed.length > 0) {
      groups.push({ suffix: 'rem', action: 'removed', ids: removed });
    }
    for (const [idx, group] of groups.entries()) {
      const { userNames, extraCount } = await resolveInlineUserNames(this.userProfiles, group.ids);
      if (userNames.length === 0) continue;
      await this.systemMessages.post({
        conversationId,
        eventId: event.id,
        suffix: group.suffix,
        actorId: event.actorId,
        block: {
          kind: 'system',
          event: 'participants_changed',
          entity: 'task',
          action: group.action,
          userNames,
          ...(extraCount ? { extraCount } : {}),
          ...(group.role ? { roleLabel: group.role } : {}),
          ...(idx === 0 && p.lockReason ? { lockReason: p.lockReason } : {}),
        },
      });
    }
  }

  private async onUpdated(taskId: string, event: DomainEvent<TaskUpdatedPayload>): Promise<void> {
    const p = event.payload;
    if (!event.actorId || p.formulaWrite) return;
    const items = await buildTaskUpdatedFieldItems(p, {
      moduleRef: this.moduleRef,
      registry: this.registryOverride,
    });
    if (items.length === 0) return;

    const conversationId = await this.taskChat.sync(taskId, event.actorId);
    if (!conversationId) return;
    await this.systemMessages.post({
      conversationId,
      eventId: event.id,
      actorId: event.actorId,
      block: {
        kind: 'system',
        event: 'fields_changed',
        entity: 'task',
        items: items.slice(0, 12),
        ...(p.lockReason ? { lockReason: p.lockReason } : {}),
      },
    });
  }

  /** Однократное системное напоминание в чате задачи за 1 рабочий день до срока (#1676). */
  private async onDeadlineSoon(
    taskId: string,
    event: DomainEvent<TaskDeadlineSoonPayload>,
  ): Promise<void> {
    const conversationId = await this.taskChat.sync(taskId, null);
    if (!conversationId) return;
    await this.systemMessages.post({
      conversationId,
      eventId: event.id,
      actorId: null,
      block: {
        kind: 'system',
        event: 'task_deadline_soon',
        systemActor: true,
        deadline: event.payload.deadline,
      },
    });
  }

  private async onOverdue(taskId: string, event: DomainEvent<TaskOverduePayload>): Promise<void> {
    const conversationId = await this.taskChat.sync(taskId, null);
    if (!conversationId) return;
    await this.systemMessages.post({
      conversationId,
      eventId: event.id,
      actorId: null,
      block: {
        kind: 'system',
        event: 'task_overdue',
        systemActor: true,
        deadline: event.payload.deadline,
      },
    });
  }

  private async onResultSet(
    taskId: string,
    event: DomainEvent<Record<string, unknown>>,
  ): Promise<void> {
    if (!event.actorId) return;
    const p = TASK_RESULT_SET_PAYLOAD(event.payload);
    if (p.fromTransition) return;
    const conversationId = await this.taskChat.sync(taskId, event.actorId);
    if (!conversationId) return;
    await this.systemMessages.post({
      conversationId,
      eventId: event.id,
      actorId: event.actorId,
      block: {
        kind: 'system',
        event: 'task_result_set',
        ...(p.excerpt ? { excerpt: truncateInline(p.excerpt, 100) } : {}),
      },
    });
  }

  private async onTypeChanged(
    taskId: string,
    event: DomainEvent<TaskTypeChangedPayload>,
  ): Promise<void> {
    if (!event.actorId) return;
    const conversationId = await this.taskChat.sync(taskId, event.actorId);
    if (!conversationId) return;
    const item: SystemFieldChangeItem = {
      label: ui.chat.systemMessage.fieldLabels.type,
      to: truncateInline(event.payload.typeName, 60),
      source: 'field',
    };
    await this.systemMessages.post({
      conversationId,
      eventId: event.id,
      actorId: event.actorId,
      block: { kind: 'system', event: 'fields_changed', entity: 'task', items: [item] },
    });
  }
}
