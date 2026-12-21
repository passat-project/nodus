import { Inject, Injectable, Optional } from '@nestjs/common';
import { PROJECT_EVENTS, SYSTEM_FIELD_IDS, type DomainEvent } from '@nodus/contracts';

import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { TaskChatService } from '../task-chat/task-chat.service.js';
import { ProjectChatService } from './project-chat.service.js';

/** Поля проекта, обновление которых меняет его карточку/вид в мессенджере без смены имени (#1585). */
const PROJECT_VISUAL_FIELDS = new Set(['color', `cf.${SYSTEM_FIELD_IDS.projectCode}`]);

/** События project.* → sync/переименование/статус/структура папок (гейт флагом chat). */
@Injectable()
export class ProjectChatHandlers {
  constructor(
    private readonly chat: ProjectChatService,
    private readonly flags: FeatureFlagService,
    @Optional() private readonly taskChat?: TaskChatService,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  /** Проверяет, требует ли проект пересинхронизации чатов задач (только для секретных или недоступных — fail-closed). */
  private async needsTaskChatPrivacySync(projectId: string): Promise<boolean> {
    if (!this.projects) return true;
    const states = await this.projects.knowledgeStates([projectId]);
    return states.get(projectId)?.visibility !== 'open';
  }

  async created(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!(await this.flags.isEnabled('chat'))) return;
    const { projectId } = event.payload as { projectId?: string };
    if (typeof projectId === 'string') await this.chat.sync(projectId, event.actorId);
  }

  async participantsChanged(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!(await this.flags.isEnabled('chat'))) return;
    const { projectId, changes, changedUserIds } = event.payload as {
      projectId?: string;
      changes?: Array<{ userId?: unknown; action?: unknown }>;
      changedUserIds?: unknown[];
    };
    if (typeof projectId !== 'string') return;
    await this.chat.sync(projectId, event.actorId);
    // Для открытых проектов ростер чатов задач не зависит от участников проекта — не нагружаем пул БД (#1709).
    if (!this.taskChat || !(await this.needsTaskChatPrivacySync(projectId))) return;
    // Читаем реальный контракт `PROJECT_EVENTS.PARTICIPANTS_CHANGED` (`changes`) и `ROSTER_SYNCED` (`changedUserIds`).
    if (Array.isArray(changes)) {
      const removed = changes
        .filter((c) => c?.action === 'removed' && typeof c.userId === 'string' && c.userId !== '')
        .map((c) => c.userId as string);
      if (removed.length === 0) return;
      await this.taskChat.syncByProject(projectId, event.actorId, removed);
      return;
    }
    if (Array.isArray(changedUserIds)) {
      const affected = changedUserIds.filter(
        (id): id is string => typeof id === 'string' && id !== '',
      );
      if (affected.length === 0) return;
      await this.taskChat.syncByProject(projectId, event.actorId, affected);
      return;
    }
    await this.taskChat.syncByProject(projectId, event.actorId);
  }

  async updated(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!(await this.flags.isEnabled('chat'))) return;
    const { projectId, name, fields } = event.payload as {
      projectId?: string;
      name?: string;
      fields?: string[];
    };
    if (typeof projectId !== 'string') return;
    if (typeof name === 'string') await this.chat.renamed(projectId, name, event.actorId);
    await this.chat.sync(projectId, event.actorId);
    await this.chat.syncStatus(projectId, event.actorId);
    // При переводе проекта в секретный пересинхронизируем беседы его задач (W11-02, #1709).
    if (
      (fields?.includes('visibility') ||
        typeof (event.payload as { visibility?: unknown }).visibility === 'string') &&
      this.taskChat &&
      (await this.needsTaskChatPrivacySync(projectId))
    ) {
      await this.taskChat.syncByProject(projectId, event.actorId);
    }
    if (fields?.some((field) => PROJECT_VISUAL_FIELDS.has(field))) {
      await this.chat.emitProjectActivity(projectId, event.actorId);
    }
  }

  async stageChanged(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!(await this.flags.isEnabled('chat'))) return;
    const { projectId } = event.payload as { projectId?: string };
    if (typeof projectId === 'string') await this.chat.syncStatus(projectId, event.actorId);
  }

  async nodeActivity(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!(await this.flags.isEnabled('chat'))) return;
    const { projectId } = event.payload as { projectId?: string };
    if (typeof projectId === 'string')
      await this.chat.emitProjectActivity(projectId, event.actorId);
  }

  async nodeDeleted(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!(await this.flags.isEnabled('chat'))) return;
    const { nodeId, projectId } = event.payload as { nodeId?: string; projectId?: string };
    if (typeof nodeId === 'string') await this.chat.nodeDeleted(nodeId, event.actorId);
    if (typeof projectId === 'string')
      await this.chat.emitProjectActivity(projectId, event.actorId);
  }
}

type ProjectChatHandlerMethod =
  'created' | 'participantsChanged' | 'updated' | 'stageChanged' | 'nodeActivity' | 'nodeDeleted';

/**
 * Подписчики project.* (I3: chat узнаёт о проектах только событиями):
 * создание/изменение состава — синк канала, общего чата и папок,
 * переименование — заголовки, смена стадии — `entity_closed`,
 * создание/перенос/правка папки — обновление дерева «Папки», удаление папки — закрытие пустого чата.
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
/** Создание, правка и перенос папки структуры (#456, #1585): обновляет дерево вкладки «Папки». */
@Injectable()
export class ProjectNodeCreatedChatHandler extends handlerFor(
  PROJECT_EVENTS.NODE_CREATED,
  'nodeActivity',
) {}
@Injectable()
export class ProjectNodeUpdatedChatHandler extends handlerFor(
  PROJECT_EVENTS.NODE_UPDATED,
  'nodeActivity',
) {}
@Injectable()
export class ProjectNodeMovedChatHandler extends handlerFor(
  PROJECT_EVENTS.NODE_MOVED,
  'nodeActivity',
) {}
/** Удаление пустой папки (#456, Р3): помечает её `project_node` закрытой и отвязывает `node_id`. */
@Injectable()
export class ProjectNodeDeletedChatHandler extends handlerFor(
  PROJECT_EVENTS.NODE_DELETED,
  'nodeDeleted',
) {}

/** Все обработчики синхронизации `project.*` в модуле `chat`. */
export const PROJECT_CHAT_HANDLERS = [
  ProjectChatHandlers,
  ProjectChatHandlerRunner,
  ProjectCreatedChatHandler,
  ProjectParticipantsChatHandler,
  ProjectRosterSyncedChatHandler,
  ProjectUpdatedChatHandler,
  ProjectStageChangedChatHandler,
  ProjectNodeCreatedChatHandler,
  ProjectNodeUpdatedChatHandler,
  ProjectNodeMovedChatHandler,
  ProjectNodeDeletedChatHandler,
] as const;
