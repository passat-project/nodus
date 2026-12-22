import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CHAT_EVENTS,
  ErrorCode,
  type ProjectNodeConversationResult,
  type SendMessageBody,
  type SendProjectNodeMessageResult,
} from '@nodus/contracts';

import { AiPrivacyContext } from '../../../core/privacy/ai-privacy-context.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  PROJECT_CHAT_READER,
  PROJECT_READER,
  type ProjectChatReader,
  type ProjectReader,
} from '../../projects/ports/project-reader.port.js';
import { ConversationMembersRepository } from '../conversations/conversation-members.repository.js';
import { ConversationsService } from '../conversations/conversations.service.js';
import { MessageDtoMapper } from '../messages/message-dto.mapper.js';
import { everMentionedFromMatches, resolveMentionTargetsFromRoster } from '../messages/mentions.js';
import { MessagesService } from '../messages/messages.service.js';
import { ProjectNodeChatRepository } from './project-node-chat.repository.js';

/** Актор-пользователь для операций ленивого чата папки проекта. */
export interface ProjectNodeChatActor {
  id: string;
  permissions: readonly string[];
}

/**
 * Сервис ленивых чатов папок проекта (`project_node`, #456, Р3/Р9):
 * пустые беседы в БД не создаются; беседа рождается атомарно с первым
 * сообщением под общим замком структуры (`lockNodeStructure`), что
 * исключает гонку с удалением папки и дубли при одновременной отправке.
 */
@Injectable()
export class ProjectNodeChatService {
  constructor(
    private readonly repo: ProjectNodeChatRepository,
    private readonly memberships: ConversationMembersRepository,
    private readonly conversations: ConversationsService,
    private readonly messages: MessagesService,
    private readonly messageMapper: MessageDtoMapper,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(PROJECT_CHAT_READER) private readonly projects: ProjectChatReader,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
    @Optional() @Inject(PROJECT_READER) private readonly projectReader?: ProjectReader,
  ) {}

  /** Открытие чата папки (`GET`): при отсутствии сообщений возвращает `conversation: null`. */
  async getForUser(
    projectId: string,
    nodeId: string,
    actor: ProjectNodeChatActor,
  ): Promise<ProjectNodeConversationResult> {
    await this.requireProjectMember(projectId, actor);
    const node = await this.projects.nodeInfo?.(projectId, nodeId);
    if (!node) throw DomainException.notFound('Project node not found');

    const conversationId = await this.repo.findByNode(nodeId);
    if (!conversationId) return { conversation: null, node };

    // Лениво добавляем участника проекта в существующую беседу папки с `following=false`
    // под замком структуры и повторной проверкой `roster` (защита от TOCTOU при
    // параллельном `open → secret` или исключении участника).
    await this.txRunner.run(async (tx) => {
      const locked = await this.projects.lockNodeStructureForChat?.(projectId, tx);
      if (!locked) throw DomainException.notFound('Project not found');
      const freshRoster = await this.projects.roster(projectId, tx);
      if (
        !freshRoster ||
        (freshRoster.managerId !== actor.id && !freshRoster.memberIds.includes(actor.id))
      ) {
        throw DomainException.notFound('Project not found');
      }
      await this.repo.addMembers(
        tx,
        conversationId,
        [{ userId: actor.id, role: actor.id === freshRoster.managerId ? 'owner' : 'member' }],
        false,
      );
    });
    const conversation = await this.conversations.item(conversationId, actor);
    return { conversation, node };
  }

  /**
   * Отправка первого сообщения в папку (`POST`): под `lockNodeStructure` атомарно
   * создаёт/находит `project_node`, добавляет состав проекта (`following=false`),
   * включает `following=true` автору и @упомянутым и отправляет сообщение.
   */
  async sendFirstMessage(
    projectId: string,
    nodeId: string,
    actor: ProjectNodeChatActor,
    body: SendMessageBody,
    idempotencyKey: string | undefined,
  ): Promise<SendProjectNodeMessageResult> {
    const preRoster = await this.requireProjectMember(projectId, actor);
    const clientMessageId = idempotencyKey ?? randomUUID();
    const rosterIds = [
      ...new Set([
        ...(preRoster.managerActive === false ? [] : [preRoster.managerId]),
        ...preRoster.memberIds,
      ]),
    ];
    const mentionMatches = body.poll
      ? []
      : await resolveMentionTargetsFromRoster(this.userProfiles, rosterIds, body.text, actor.id);
    const everMentioned = body.poll
      ? []
      : everMentionedFromMatches(body.text, actor.id, mentionMatches);

    const { conversationId, txResult } = await this.txRunner.run(async (tx) => {
      const locked = await this.projects.lockNodeStructureForChat?.(projectId, tx);
      if (!locked) throw DomainException.notFound('Project not found');
      if (locked.archived) {
        throw new DomainException(
          ErrorCode.VALIDATION_FAILED,
          'Archived project structure is read-only',
        );
      }
      const node = await this.projects.nodeInfo?.(projectId, nodeId, tx);
      if (!node) throw DomainException.notFound('Project node not found');

      const roster = await this.projects.roster(projectId, tx);
      if (!roster || (roster.managerId !== actor.id && !roster.memberIds.includes(actor.id))) {
        throw DomainException.notFound('Project not found');
      }
      const status = await this.projects.projectStatus?.(projectId, tx);
      const { id, created } = await this.repo.findOrCreate(tx, {
        projectId,
        nodeId,
        createdBy: roster.managerId,
        entityClosed: status?.closed ?? false,
      });

      const desired = [
        ...new Set([
          ...(roster.managerActive === false ? [] : [roster.managerId]),
          ...roster.memberIds,
        ]),
      ];
      const added = await this.repo.addMembers(
        tx,
        id,
        desired.map((userId) => ({
          userId,
          role: userId === roster.managerId ? 'owner' : 'member',
        })),
        false,
      );
      await this.memberships.setFollowingMany(id, [actor.id, ...mentionMatches], true, tx);
      if (created) {
        await this.eventBus.emit(
          tx,
          CHAT_EVENTS.CONVERSATION_CREATED,
          {
            conversationId: id,
            type: 'project_node',
            title: null,
            createdBy: roster.managerId,
            memberIds: added,
          },
          { actorId: actor.id, aggregateType: 'conversation', aggregateId: id },
        );
      }

      // Fail-closed проверка секретности проекта (ADR-0050, #1711): вложения и голосовые
      // в папках секретных проектов не уходят на OCR/STT и не шлют открытый `project_activity`.
      const states = this.projectReader
        ? await this.projectReader.knowledgeStates([projectId], tx)
        : null;
      const isSecret = !states || states.get(projectId)?.visibility !== 'open';
      if (isSecret && AiPrivacyContext.shouldExcludeConfidential()) {
        throw DomainException.notFound('Project not found');
      }

      const sendResult = await this.messages.sendInTx(tx, {
        actor,
        conversationId: id,
        body,
        clientMessageId,
        mentionMatches,
        everMentioned,
        confidential: isSecret,
        skipOcr: isSecret,
      });
      return { conversationId: id, txResult: sendResult };
    });

    const finalResult = await this.messages.runPostSendEffects(
      actor,
      conversationId,
      body,
      txResult,
    );
    const [conversation, message] = await Promise.all([
      this.conversations.item(conversationId, actor),
      this.messageMapper.toDto(finalResult.message, {
        viewerId: actor.id,
        members: finalResult.members,
        skipPreviewWarmup: true,
      }),
    ]);
    return { conversation, message, replayed: finalResult.replayed };
  }

  private async requireProjectMember(
    projectId: string,
    actor: ProjectNodeChatActor,
  ): Promise<{ managerId: string; managerActive?: boolean; memberIds: string[] }> {
    if (!(await this.projects.canView(projectId, actor))) {
      throw DomainException.notFound('Project not found');
    }
    const roster = await this.projects.roster(projectId);
    const isActiveManager =
      roster !== null && roster.managerActive !== false && roster.managerId === actor.id;
    if (!roster || (!isActiveManager && !roster.memberIds.includes(actor.id))) {
      throw DomainException.notFound('Project not found');
    }
    return roster;
  }
}
