import { Inject, Injectable } from '@nestjs/common';
import { CHAT_EVENTS, type DomainEvent } from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  PROJECT_CHAT_READER,
  type ProjectChatReader,
} from '../../projects/ports/project-reader.port.js';
import { ProjectChatRepository } from './project-chat.repository.js';

/**
 * Беседы проекта (#52 Р8, #456 Р2): `project_channel` (канал объявлений),
 * `project_chat` (общий чат проекта, `post='member'`) и существующие `project_node`.
 * Синхронизация под `FOR UPDATE` строго в порядке `project_channel → project_chat →
 * project_node ORDER BY id ASC` (исключает дедлоки ABBA); выбывшие удаляются из
 * всех бесед проекта с `chat.member_removed` (gateway вызывает `revokeConvRoom`).
 */
@Injectable()
export class ProjectChatService {
  constructor(
    private readonly repo: ProjectChatRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(PROJECT_CHAT_READER) private readonly projects: ProjectChatReader,
  ) {}

  /** Привести канал, общий чат и живые папки проекта к актуальному составу; возвращает id канала. */
  async sync(projectId: string, actorId: string | null): Promise<string | null> {
    const result = await this.syncAll(projectId, actorId);
    return result?.channelId ?? null;
  }

  /** Синхронизирует `project_channel`, `project_chat` и существующие `project_node` в одной tx. */
  async syncAll(
    projectId: string,
    actorId: string | null,
  ): Promise<{ channelId: string; chatId: string } | null> {
    const preRoster = await this.projects.roster(projectId);
    if (!preRoster) return null;
    const projectName = await this.projectNameOf(projectId);
    const channelTitle = `Проект: ${projectName}`;
    const chatTitle = `Чат: ${projectName}`;
    const preStatus = await this.projects.projectStatus?.(projectId);
    const initialClosed = preStatus?.closed ?? false;

    return this.txRunner.run(async (tx) => {
      const channel = await this.repo.findOrCreate(
        tx,
        projectId,
        channelTitle,
        preRoster.managerId,
        'project_channel',
        initialClosed,
      );
      const chat = await this.repo.findOrCreate(
        tx,
        projectId,
        chatTitle,
        preRoster.managerId,
        'project_chat',
        initialClosed,
      );
      const nodeIds = await this.repo.listNodeConversationIds(tx, projectId);

      // Единый порядок блокировок (Р2): project_channel → project_chat → project_node ORDER BY id ASC.
      await this.repo.lock(tx, channel.id);
      await this.repo.lock(tx, chat.id);
      for (const nodeConvId of nodeIds) {
        await this.repo.lock(tx, nodeConvId);
      }

      const roster = await this.projects.roster(projectId, tx);
      if (!roster) {
        for (const id of [channel.id, chat.id, ...nodeIds]) {
          const current = await this.repo.members(tx, id);
          await this.removeMembers(tx, id, current, actorId);
        }
        return null;
      }

      const status = await this.projects.projectStatus?.(projectId, tx);
      if (status) {
        await this.repo.setProjectClosed(tx, projectId, status.closed);
      }

      await this.syncOneConversation(tx, {
        id: channel.id,
        type: 'project_channel',
        title: channelTitle,
        created: channel.created,
        roster,
        actorId,
        defaultFollowing: true,
      });
      await this.syncOneConversation(tx, {
        id: chat.id,
        type: 'project_chat',
        title: chatTitle,
        created: chat.created,
        roster,
        actorId,
        defaultFollowing: true,
      });
      for (const nodeConvId of nodeIds) {
        await this.syncOneConversation(tx, {
          id: nodeConvId,
          type: 'project_node',
          title: null,
          created: false,
          roster,
          actorId,
          // В существующие папки новых участников проекта добавляем тихо (`following=false`).
          defaultFollowing: false,
        });
      }
      return { channelId: channel.id, chatId: chat.id };
    });
  }

  /** Переименование проекта: обновляет заголовки `project_channel` и `project_chat`. */
  async renamed(projectId: string, name: string, actorId: string | null): Promise<void> {
    await this.txRunner.run(async (tx) => {
      const pairs: Array<{ id: string | null; title: string }> = [
        { id: await this.repo.find(tx, projectId, 'project_channel'), title: `Проект: ${name}` },
        { id: await this.repo.find(tx, projectId, 'project_chat'), title: `Чат: ${name}` },
      ];
      for (const item of pairs) {
        if (!item.id) continue;
        await this.repo.rename(tx, item.id, item.title);
        await this.eventBus.emit(
          tx,
          CHAT_EVENTS.CONVERSATION_UPDATED,
          { conversationId: item.id, title: item.title },
          { actorId, aggregateType: 'conversation', aggregateId: item.id },
        );
      }
    });
  }

  /** Синхронизирует `entity_closed` всех бесед проекта после смены стадии/архивации (#456). */
  async syncStatus(projectId: string, actorId: string | null): Promise<void> {
    const status = await this.projects.projectStatus?.(projectId);
    if (!status) return;
    await this.txRunner.run(async (tx) => {
      const updatedIds = await this.repo.setProjectClosed(tx, projectId, status.closed);
      for (const id of updatedIds) {
        await this.eventBus.emit(
          tx,
          CHAT_EVENTS.CONVERSATION_UPDATED,
          { conversationId: id },
          { actorId, aggregateType: 'conversation', aggregateId: id },
        );
      }
    });
  }

  /** Закрывает пустую беседу `project_node` при удалении папки структуры (I3, Р3). */
  async nodeDeleted(nodeId: string, actorId: string | null): Promise<void> {
    await this.txRunner.run(async (tx) => {
      const id = await this.repo.closeDeletedNode(tx, nodeId);
      if (!id) return;
      await this.eventBus.emit(
        tx,
        CHAT_EVENTS.CONVERSATION_UPDATED,
        { conversationId: id },
        { actorId, aggregateType: 'conversation', aggregateId: id },
      );
    });
  }

  /** Канал для карточки проекта и вкладки «Проекты»: только видимый проект + участие (404). */
  async openForUser(
    projectId: string,
    user: { id: string; permissions: readonly string[] },
  ): Promise<string> {
    const synced = await this.openSyncedForUser(projectId, user);
    return synced.channelId;
  }

  /** Общий чат проекта (`project_chat`): find-or-create + sync; не-участник — 404. */
  async openChatForUser(
    projectId: string,
    user: { id: string; permissions: readonly string[] },
  ): Promise<string> {
    const synced = await this.openSyncedForUser(projectId, user);
    return synced.chatId;
  }

  private async openSyncedForUser(
    projectId: string,
    user: { id: string; permissions: readonly string[] },
  ): Promise<{ channelId: string; chatId: string }> {
    const roster = (await this.projects.canView(projectId, user))
      ? await this.projects.roster(projectId)
      : null;
    const isMember =
      roster !== null && (roster.memberIds.includes(user.id) || roster.managerId === user.id);
    if (!isMember) throw DomainException.notFound('Project not found');
    // Быстрый read-only путь (#1431): если обе беседы уже существуют и пользователь
    // в них состоит, не берём `FOR UPDATE` транзакцией `syncAll` на каждое открытие карточки.
    const existing = await this.repo.findSyncedForUser?.(projectId, user.id);
    if (existing) return existing;
    const synced = await this.syncAll(projectId, user.id);
    if (!synced) throw DomainException.notFound('Project not found');
    return synced;
  }

  private async syncOneConversation(
    tx: TransactionClient,
    params: {
      id: string;
      type: 'project_channel' | 'project_chat' | 'project_node';
      title: string | null;
      created: boolean;
      roster: { managerId: string; memberIds: string[] };
      actorId: string | null;
      defaultFollowing: boolean;
    },
  ): Promise<void> {
    const { id, type, title, created, roster, actorId, defaultFollowing } = params;
    const current = await this.repo.members(tx, id);
    const currentSet = new Set(current);
    const desired = new Set([roster.managerId, ...roster.memberIds]);
    const roleChanges = (await this.repo.roles(tx, id))
      .filter(
        (row) =>
          desired.has(row.userId) &&
          row.role !== (row.userId === roster.managerId ? 'owner' : 'member'),
      )
      .map((row) => ({
        userId: row.userId,
        role: row.userId === roster.managerId ? 'owner' : 'member',
      }));
    if (roleChanges.length > 0) await this.repo.updateRoles(tx, id, roleChanges);

    const added = await this.repo.addMembers(
      tx,
      id,
      [...desired]
        .filter((userId) => !currentSet.has(userId))
        .map((userId) => ({
          userId,
          role: userId === roster.managerId ? 'owner' : 'member',
        })),
      defaultFollowing,
    );
    const meta = { actorId, aggregateType: 'conversation', aggregateId: id };
    if (created) {
      await this.eventBus.emit(
        tx,
        CHAT_EVENTS.CONVERSATION_CREATED,
        { conversationId: id, type, title, createdBy: roster.managerId, memberIds: added },
        meta,
      );
    } else if (added.length > 0) {
      await this.eventBus.emit(
        tx,
        CHAT_EVENTS.MEMBER_ADDED,
        { conversationId: id, userIds: added, role: 'member' },
        meta,
      );
    }
    await this.removeMembers(
      tx,
      id,
      current.filter((userId) => !desired.has(userId)),
      actorId,
    );
  }

  private async removeMembers(
    tx: TransactionClient,
    conversationId: string,
    userIds: string[],
    actorId: string | null,
  ): Promise<void> {
    await this.repo.removeMembers(tx, conversationId, userIds);
    for (const userId of userIds) {
      await this.eventBus.emit(
        tx,
        CHAT_EVENTS.MEMBER_REMOVED,
        { conversationId, userId, actorId },
        { actorId, aggregateType: 'conversation', aggregateId: conversationId },
      );
    }
  }

  private async projectNameOf(projectId: string): Promise<string> {
    const [ref] = await this.projects.refs([projectId]);
    return ref?.name ?? projectId;
  }
}

/** События project.* → sync/переименование/статус/удаление папки (гейт флагом chat). */
@Injectable()
export class ProjectChatHandlers {
  constructor(
    private readonly chat: ProjectChatService,
    private readonly flags: FeatureFlagService,
  ) {}

  async created(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!(await this.flags.isEnabled('chat'))) return;
    const { projectId } = event.payload as { projectId?: string };
    if (typeof projectId === 'string') await this.chat.sync(projectId, event.actorId);
  }

  async participantsChanged(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!(await this.flags.isEnabled('chat'))) return;
    const { projectId } = event.payload as { projectId?: string };
    if (typeof projectId === 'string') await this.chat.sync(projectId, event.actorId);
  }

  async updated(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!(await this.flags.isEnabled('chat'))) return;
    const { projectId, name } = event.payload as { projectId?: string; name?: string };
    if (typeof projectId !== 'string') return;
    if (typeof name === 'string') await this.chat.renamed(projectId, name, event.actorId);
    await this.chat.sync(projectId, event.actorId);
    await this.chat.syncStatus(projectId, event.actorId);
  }

  async stageChanged(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!(await this.flags.isEnabled('chat'))) return;
    const { projectId } = event.payload as { projectId?: string };
    if (typeof projectId === 'string') await this.chat.syncStatus(projectId, event.actorId);
  }

  async nodeDeleted(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!(await this.flags.isEnabled('chat'))) return;
    const { nodeId } = event.payload as { nodeId?: string };
    if (typeof nodeId === 'string') await this.chat.nodeDeleted(nodeId, event.actorId);
  }
}
