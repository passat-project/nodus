import { Injectable } from '@nestjs/common';
import { PROJECT_EVENTS, type DomainEvent } from '@nodus/contracts';

import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { ProjectChatHandlers } from './project-chat.service.js';

type ProjectChatHandlerMethod =
  'created' | 'participantsChanged' | 'updated' | 'stageChanged' | 'nodeDeleted';

/**
 * Подписчики project.* (I3: chat узнаёт о проектах только событиями):
 * создание/изменение состава — синк канала, общего чата и папок,
 * переименование — заголовки, смена стадии — `entity_closed`, удаление папки — закрытие пустого чата.
 */
@Injectable()
class ProjectChatHandlerRunner {
  constructor(
    readonly handlers: ProjectChatHandlers,
    private readonly featureFlags: FeatureFlagService,
  ) {}

  async run(
    method: ProjectChatHandlerMethod,
    event: DomainEvent<Record<string, unknown>>,
  ): Promise<void> {
    if (!(await this.featureFlags.isEnabled('chat'))) return;
    await this.handlers[method](event);
  }
}

export { ProjectChatHandlerRunner };

const handlerFor = (eventType: string, method: ProjectChatHandlerMethod) => {
  @Injectable()
  class Handler {
    static readonly eventType = eventType;
    constructor(readonly runner: ProjectChatHandlerRunner) {}
    handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
      return this.runner.run(method, event);
    }
  }
  return Handler;
};

@Injectable()
export class ProjectCreatedChatHandler extends handlerFor(PROJECT_EVENTS.CREATED, 'created') {}
@Injectable()
export class ProjectParticipantsChatHandler extends handlerFor(
  PROJECT_EVENTS.PARTICIPANTS_CHANGED,
  'participantsChanged',
) {}
/** Автопересчёт состава (#699): для ростера канала/чата — то же изменение. */
@Injectable()
export class ProjectRosterSyncedChatHandler extends handlerFor(
  PROJECT_EVENTS.ROSTER_SYNCED,
  'participantsChanged',
) {}
@Injectable()
export class ProjectUpdatedChatHandler extends handlerFor(PROJECT_EVENTS.UPDATED, 'updated') {}
/** Смена стадии проекта (#456): обновляет `entity_closed` для автоскрытия завершённых. */
@Injectable()
export class ProjectStageChangedChatHandler extends handlerFor(
  PROJECT_EVENTS.STAGE_CHANGED,
  'stageChanged',
) {}
/** Удаление пустой папки (#456, Р3): помечает её `project_node` закрытой и отвязывает `node_id`. */
@Injectable()
export class ProjectNodeDeletedChatHandler extends handlerFor(
  PROJECT_EVENTS.NODE_DELETED,
  'nodeDeleted',
) {}
