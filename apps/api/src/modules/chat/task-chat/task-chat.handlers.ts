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

  async run(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!(await this.featureFlags.isEnabled('chat'))) return;
    const taskId = event.payload.taskId;
    if (typeof taskId === 'string') await this.chat.sync(taskId, event.actorId);
  }
}

export { TaskChatSyncRunner };

const handlerFor = (eventType: string) => {
  @Injectable()
  class Handler {
    static readonly eventType = eventType;
    constructor(readonly runner: TaskChatSyncRunner) {}
    handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
      return this.runner.run(event);
    }
  }
  return Handler;
};

@Injectable()
export class TaskCreatedChatHandler extends handlerFor(TASK_EVENTS.CREATED) {}
@Injectable()
export class TaskAssignedChatHandler extends handlerFor(TASK_EVENTS.ASSIGNED) {}
@Injectable()
export class TaskParticipantsChatHandler extends handlerFor(TASK_EVENTS.PARTICIPANTS_CHANGED) {}
/** Удаление задачи — состав беседы распускается и чистится OCR-кэш вложений (ADR-0050, #1264). */
@Injectable()
export class TaskDeletedChatHandler {
  static readonly eventType = TASK_EVENTS.DELETED;
  constructor(
    private readonly runner: TaskChatSyncRunner,
    private readonly chat: TaskChatService,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    await this.runner.run(event);
    const taskId = event.payload.taskId;
    if (typeof taskId === 'string') {
      await this.chat.purgeAttachmentTexts(taskId);
    }
  }
}

/** Переименование задачи и перевод в конфиденциальные (ADR-0050, #1264). */
@Injectable()
export class TaskUpdatedChatHandler {
  static readonly eventType = TASK_EVENTS.UPDATED;
  constructor(
    private readonly chat: TaskChatService,
    private readonly featureFlags: FeatureFlagService,
  ) {}

  async handle(
    event: DomainEvent<{ taskId?: string; fields?: string[]; confidential?: unknown }>,
  ): Promise<void> {
    const { taskId, fields, confidential } = event.payload;
    if (typeof taskId === 'string' && (confidential === true || fields?.includes('confidential'))) {
      // Независимо от флага `chat` сносим OCR-кэш вложений беседы конфиденциальной задачи.
      await this.chat.purgeAttachmentTexts(taskId, {
        onlyIfConfidential: confidential !== true,
      });
    }
    if (!(await this.featureFlags.isEnabled('chat'))) return;
    if (typeof taskId === 'string' && fields?.includes('title')) {
      await this.chat.touch(taskId, event.actorId);
    }
  }
}
