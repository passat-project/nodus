import { Injectable } from '@nestjs/common';
import { TASK_EVENTS, type DomainEvent } from '@nodus/contracts';

import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { TaskChatService } from './task-chat.service.js';

/**
 * Подписчики task.* (I3: chat узнаёт о задачах только событиями): создание
 * задачи, смена ответственного и участников — синхронизация состава беседы
 * задачи. Идемпотентны (повторная доставка outbox приводит к тому же
 * составу). Один класс на тип события (диспетчер регистрирует по static
 * eventType, дедуп — по имени класса).
 */
@Injectable()
class TaskChatSyncRunner {
  constructor(
    private readonly chat: TaskChatService,
    private readonly featureFlags: FeatureFlagService,
  ) {}

  async run(event: DomainEvent<Record<string, unknown>>, touchIfUnchanged = false): Promise<void> {
    if (!(await this.featureFlags.isEnabled('chat'))) return;
    const taskId = event.payload.taskId;
    if (typeof taskId === 'string') {
      await this.chat.sync(taskId, event.actorId, { touchIfUnchanged });
    }
  }

  async runState(event: DomainEvent<Record<string, unknown>>, touchOnNoop = false): Promise<void> {
    if (!(await this.featureFlags.isEnabled('chat'))) return;
    const taskId = event.payload.taskId;
    if (typeof taskId === 'string') {
      await this.chat.syncEntityState(taskId, event.actorId, touchOnNoop);
    }
  }

  async runTouch(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!(await this.featureFlags.isEnabled('chat'))) return;
    const taskId = event.payload.taskId;
    if (typeof taskId === 'string') {
      await this.chat.touch(taskId, event.actorId);
    }
  }
}

export { TaskChatSyncRunner };

const handlerFor = (eventType: string, touchIfUnchanged = false) => {
  @Injectable()
  class Handler {
    static readonly eventType = eventType;
    constructor(readonly runner: TaskChatSyncRunner) {}
    handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
      return this.runner.run(event, touchIfUnchanged);
    }
  }
  return Handler;
};

@Injectable()
export class TaskCreatedChatHandler extends handlerFor(TASK_EVENTS.CREATED) {}
@Injectable()
export class TaskAssignedChatHandler extends handlerFor(TASK_EVENTS.ASSIGNED, true) {}
@Injectable()
export class TaskParticipantsChatHandler extends handlerFor(TASK_EVENTS.PARTICIPANTS_CHANGED) {}
/** Удаление задачи — состав беседы распускается (очистка OCR вложений — в `ChatConfidentialFilesHandler`). */
@Injectable()
export class TaskDeletedChatHandler extends handlerFor(TASK_EVENTS.DELETED) {}

/** Смена стадии/статуса/завершение задачи (#456): перечитывает `project_id` и `entity_closed`. */
const stateHandlerFor = (eventType: string, touchOnNoop = false) => {
  @Injectable()
  class StateHandler {
    static readonly eventType = eventType;
    constructor(readonly runner: TaskChatSyncRunner) {}
    handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
      return this.runner.runState(event, touchOnNoop);
    }
  }
  return StateHandler;
};

@Injectable()
export class TaskStageChangedChatHandler extends stateHandlerFor(TASK_EVENTS.STAGE_CHANGED, true) {}
@Injectable()
export class TaskStatusChangedChatHandler extends stateHandlerFor(
  TASK_EVENTS.STATUS_CHANGED,
  true,
) {}
@Injectable()
export class TaskCompletedChatHandler extends stateHandlerFor(TASK_EVENTS.COMPLETED) {}

/** Смена типа задачи (#1585): уведомляет чат об обновлении `TaskRef.type`. */
@Injectable()
export class TaskTypeChangedChatHandler {
  static readonly eventType = TASK_EVENTS.TYPE_CHANGED;
  constructor(readonly runner: TaskChatSyncRunner) {}
  handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    return this.runner.runTouch(event);
  }
}

/** Поля задачи из `TASK_EVENTS.UPDATED`, отображаемые в `TaskRef` / карточке чата (#252, #1585). */
const TASK_REF_TOUCH_FIELDS = new Set(['title', 'assigneeId', 'deadline', 'stageId']);

/** Переименование, правка реквизитов или перенос задачи между проектами (#252, #456, #1585). */
@Injectable()
export class TaskUpdatedChatHandler {
  static readonly eventType = TASK_EVENTS.UPDATED;
  constructor(
    private readonly chat: TaskChatService,
    private readonly featureFlags: FeatureFlagService,
  ) {}

  async handle(event: DomainEvent<{ taskId?: string; fields?: string[] }>): Promise<void> {
    if (!(await this.featureFlags.isEnabled('chat'))) return;
    const { taskId, fields } = event.payload;
    if (typeof taskId !== 'string') return;
    if (fields?.includes('projectId')) {
      // Полная синхронизация состава (W11-02, #1709): при переносе задачи в секретный проект
      // исключает внешних участников из `conversation_members` и обновляет `project_id`.
      await this.chat.sync(taskId, event.actorId);
    }
    if (fields?.some((field) => TASK_REF_TOUCH_FIELDS.has(field))) {
      await this.chat.touch(taskId, event.actorId);
    }
  }
}
