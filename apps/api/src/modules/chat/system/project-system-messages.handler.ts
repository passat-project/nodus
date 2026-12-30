import { Inject, Injectable, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  PROJECT_EVENTS,
  ui,
  type DomainEvent,
  type ProjectActionPressedPayload,
  type ProjectNodeActionExecutedPayload,
  type ProjectNodeUpdatedPayload,
  type ProjectParticipantsChangedPayload,
  type ProjectStageChangedPayload,
  type ProjectUpdatedPayload,
  type SystemFieldChangeItem,
} from '@nodus/contracts';

import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import { ProjectChatService } from '../project-chat/project-chat.service.js';
import { ProjectNodeChatRepository } from '../project-node-chat/project-node-chat.repository.js';
import {
  buildCustomFieldChangeItems,
  resolveInlineUserNames,
  truncateInline,
} from './system-field-labels.helper.js';
import { SystemMessageService } from './system-message.service.js';
import { buildProjectUpdatedFieldItems } from './task-project-fields.helper.js';

/**
 * Обработчик системных сообщений для общего чата проекта (`project_chat`)
 * и существующих ленивых чатов папок (`project_node`, #733).
 *
 * Гарантии:
 * - В канал проекта (`project_channel`) логи полей и участников НЕ пишутся.
 * - `project.roster_synced` (авто-проекция из задач) игнорируется.
 * - Формульные правки (`automatic: true`) игнорируются.
 * - Для `project_node` пишет ТОЛЬКО если беседа папки уже существует —
 *   пустые ленивые чаты папок не создаются.
 */
@Injectable()
export class ProjectSystemMessagesHandler {
  static readonly eventTypes = [
    PROJECT_EVENTS.STAGE_CHANGED,
    PROJECT_EVENTS.ACTION_PRESSED,
    PROJECT_EVENTS.UPDATED,
    PROJECT_EVENTS.PARTICIPANTS_CHANGED,
    PROJECT_EVENTS.NODE_UPDATED,
    PROJECT_EVENTS.NODE_ACTION_EXECUTED,
  ] as const;

  constructor(
    private readonly systemMessages: SystemMessageService,
    private readonly projectChat: ProjectChatService,
    private readonly nodeChatRepo: ProjectNodeChatRepository,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
    @Optional() private readonly moduleRef?: ModuleRef,
    @Optional() private readonly registryOverride?: CustomFieldRegistry,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    switch (event.type) {
      case PROJECT_EVENTS.STAGE_CHANGED:
        await this.onStageChanged(event as DomainEvent<ProjectStageChangedPayload>);
        return;
      case PROJECT_EVENTS.ACTION_PRESSED:
        await this.onActionPressed(event as DomainEvent<ProjectActionPressedPayload>);
        return;
      case PROJECT_EVENTS.UPDATED:
        await this.onUpdated(event as DomainEvent<ProjectUpdatedPayload>);
        return;
      case PROJECT_EVENTS.PARTICIPANTS_CHANGED:
        await this.onParticipantsChanged(event as DomainEvent<ProjectParticipantsChangedPayload>);
        return;
      case PROJECT_EVENTS.NODE_UPDATED:
        await this.onNodeUpdated(event as DomainEvent<ProjectNodeUpdatedPayload>);
        return;
      case PROJECT_EVENTS.NODE_ACTION_EXECUTED:
        await this.onNodeActionExecuted(event as DomainEvent<ProjectNodeActionExecutedPayload>);
        return;
    }
  }

  private async resolveProjectChatId(
    projectId: string,
    actorId: string | null,
  ): Promise<string | null> {
    const synced = await this.projectChat.syncAll(projectId, actorId);
    return synced?.chatId ?? null;
  }

  private async onStageChanged(event: DomainEvent<ProjectStageChangedPayload>): Promise<void> {
    const p = event.payload;
    const chatId = await this.resolveProjectChatId(p.projectId, event.actorId);
    if (!chatId) return;
    const automatic = Boolean(p.automation || !event.actorId);
    await this.systemMessages.post({
      conversationId: chatId,
      eventId: event.id,
      actorId: automatic ? null : event.actorId,
      block: {
        kind: 'system',
        event: 'stage_changed',
        entity: 'project',
        ...(p.transitionName ? { transitionName: p.transitionName } : {}),
        ...(p.fromStageName ? { fromStageName: p.fromStageName } : {}),
        toStageName: p.toStageName,
        ...(automatic ? { automatic: true, systemActor: true } : {}),
        ...(p.comment ? { comment: p.comment } : {}),
      },
    });
  }

  private async onActionPressed(event: DomainEvent<ProjectActionPressedPayload>): Promise<void> {
    const p = event.payload;
    const chatId = await this.resolveProjectChatId(p.projectId, event.actorId);
    if (!chatId) return;
    await this.systemMessages.post({
      conversationId: chatId,
      eventId: event.id,
      actorId: event.actorId,
      block: {
        kind: 'system',
        event: 'action_pressed',
        entity: 'project',
        actionName: p.actionName,
        ...(p.comment ? { comment: p.comment } : {}),
        ...(!event.actorId ? { systemActor: true } : {}),
      },
    });
  }

  private async onUpdated(event: DomainEvent<ProjectUpdatedPayload>): Promise<void> {
    const p = event.payload;
    if (!event.actorId || p.automatic) return;
    const chatId = await this.resolveProjectChatId(p.projectId, event.actorId);
    if (!chatId) return;

    if (typeof p.archived === 'boolean') {
      await this.systemMessages.post({
        conversationId: chatId,
        eventId: event.id,
        suffix: 'archive',
        actorId: event.actorId,
        block: {
          kind: 'system',
          event: 'project_archived',
          archived: p.archived,
        },
      });
    }

    const items = await buildProjectUpdatedFieldItems(p, {
      moduleRef: this.moduleRef,
      registry: this.registryOverride,
    });
    if (items.length === 0) return;

    await this.systemMessages.post({
      conversationId: chatId,
      eventId: event.id,
      suffix: 'fields',
      actorId: event.actorId,
      block: {
        kind: 'system',
        event: 'fields_changed',
        entity: 'project',
        items: items.slice(0, 12),
      },
    });
  }

  private async onParticipantsChanged(
    event: DomainEvent<ProjectParticipantsChangedPayload>,
  ): Promise<void> {
    const p = event.payload;
    if (!p.changes || p.changes.length === 0) return;
    const chatId = await this.resolveProjectChatId(p.projectId, event.actorId);
    if (!chatId) return;

    if (p.reason === 'join' || p.reason === 'leave') {
      const ids = p.changes.map((c) => c.userId);
      const { userNames, extraCount } = await resolveInlineUserNames(this.userProfiles, ids);
      if (userNames.length === 0) return;
      await this.systemMessages.post({
        conversationId: chatId,
        eventId: event.id,
        actorId: event.actorId,
        block: {
          kind: 'system',
          event: 'participants_changed',
          entity: 'project',
          action: p.reason === 'join' ? 'joined' : 'left',
          userNames,
          ...(extraCount ? { extraCount } : {}),
          // Имя уже в начале строки «Иван Иванов · Вступил в проект» — не дублируем автором.
          systemActor: true,
        },
      });
      return;
    }

    const added = p.changes.filter((c) => c.action === 'added').map((c) => c.userId);
    const removed = p.changes.filter((c) => c.action === 'removed').map((c) => c.userId);
    const roleChanged = p.changes.filter((c) => c.action === 'role_changed').map((c) => c.userId);

    const groups: Array<{
      suffix: string;
      action: 'added' | 'removed' | 'role_changed';
      ids: string[];
    }> = [];
    if (added.length > 0) groups.push({ suffix: 'add', action: 'added', ids: added });
    if (removed.length > 0) groups.push({ suffix: 'rem', action: 'removed', ids: removed });
    if (roleChanged.length > 0)
      groups.push({ suffix: 'role', action: 'role_changed', ids: roleChanged });

    for (const group of groups) {
      const { userNames, extraCount } = await resolveInlineUserNames(this.userProfiles, group.ids);
      if (userNames.length === 0) continue;
      await this.systemMessages.post({
        conversationId: chatId,
        eventId: event.id,
        suffix: group.suffix,
        actorId: event.actorId,
        block: {
          kind: 'system',
          event: 'participants_changed',
          entity: 'project',
          action: group.action,
          userNames,
          ...(extraCount ? { extraCount } : {}),
          ...(!event.actorId ? { systemActor: true } : {}),
        },
      });
    }
  }

  private async onNodeUpdated(event: DomainEvent<ProjectNodeUpdatedPayload>): Promise<void> {
    const p = event.payload;
    if (!event.actorId) return;
    // Ленивые пустые чаты папок НЕ создаём: пишем только в уже существующую беседу папки.
    const nodeChatId = await this.nodeChatRepo.findByNode(p.nodeId);
    if (!nodeChatId) return;

    const labels = ui.chat.systemMessage.fieldLabels;
    const items: SystemFieldChangeItem[] = [];
    if (p.fields.includes('name') && p.name) {
      items.push({ label: labels.name, to: truncateInline(p.name, 60), source: 'field' });
    }
    if (p.fields.includes('description')) {
      items.push({ label: labels.description, source: 'field' });
    }
    if (p.fields.includes('code')) {
      items.push({
        label: labels.code,
        ...(p.code ? { to: truncateInline(p.code, 40) } : { to: null }),
        source: 'field',
      });
    }
    if (p.fields.includes('kindId')) {
      items.push({ label: labels.nodeKind, source: 'field' });
    }
    const cfItems = await buildCustomFieldChangeItems(p.customFieldChanges, {
      moduleRef: this.moduleRef,
      registry: this.registryOverride,
    });
    items.push(...cfItems);
    if (items.length === 0) return;

    await this.systemMessages.post({
      conversationId: nodeChatId,
      eventId: event.id,
      actorId: event.actorId,
      block: {
        kind: 'system',
        event: 'fields_changed',
        entity: 'node',
        items: items.slice(0, 12),
      },
    });
  }

  private async onNodeActionExecuted(
    event: DomainEvent<ProjectNodeActionExecutedPayload>,
  ): Promise<void> {
    const p = event.payload;
    const nodeChatId = await this.nodeChatRepo.findByNode(p.nodeId);
    if (!nodeChatId) return;
    await this.systemMessages.post({
      conversationId: nodeChatId,
      eventId: event.id,
      actorId: event.actorId,
      block: {
        kind: 'system',
        event: 'action_pressed',
        entity: 'node',
        actionName: p.actionName,
        ...(p.comment ? { comment: p.comment } : {}),
        ...(!event.actorId ? { systemActor: true } : {}),
      },
    });
  }
}
