import { randomUUID } from 'node:crypto';
import { ErrorCode, type SendMessageBody } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { ProjectChatReader } from '../../projects/ports/project-reader.port.js';
import type { ConversationDraftsRepository } from '../conversations/conversation-drafts.repository.js';
import type { ConversationMembersRepository } from '../conversations/conversation-members.repository.js';
import type {
  ConversationsRepository,
  MemberRow,
} from '../conversations/conversations.repository.js';
import { activeProjectRosterIds } from '../conversations/roster-active.helper.js';
import { buildPollBlock, buildPollDraft } from '../polls/poll-draft.js';
import type { PollsRepository } from '../polls/polls.repository.js';
import type { StickersRepository } from '../stickers/stickers.repository.js';
import type { BacklinksWriteRepository } from '../backlinks/backlinks-write.repository.js';
import type { VaultWriteRepository } from '../vault/vault-write.repository.js';
import type { VoiceTranscribeService } from '../voice/voice-transcribe.service.js';
import { assertDirectPeerActive } from './direct-peer-guard.js';
import { addMentionWatchers } from './mentions.js';
import type { MessageDtoMapper } from './message-dto.mapper.js';
import type { MessageRow } from './message-row.js';
import {
  attachSendFiles,
  emitMessageSentEvent,
  emitProjectActivityEvent,
} from './messages-edit-attachments.js';
import {
  assertCanPostRoot,
  assertReplaySameConversation,
  loadValidatedThreadRoot,
} from './messages-send-guards.js';
import {
  applyRootPostAuthorWatch,
  applyThreadReplyEffects,
  loadReplyQuote,
  resolveConversationEntityRef,
  resolveSendSticker,
} from './messages-send-prepare.js';
import type { MessagesRepository } from './messages.repository.js';
import type { MessagesWriteRepository } from './messages-write.repository.js';
import { assertUrgentSendAllowedBy } from './send-urgent.policy.js';
import type { ThreadParticipantsRepository } from './thread-participants.repository.js';

/** Зависимости транзакционного ядра отправки сообщения (вынесено из `MessagesService`, I5). */
export interface SendInTxDeps {
  repo: MessagesRepository;
  writes: MessagesWriteRepository;
  conversations: ConversationsRepository;
  memberships: ConversationMembersRepository;
  drafts: ConversationDraftsRepository;
  mapper: MessageDtoMapper;
  eventBus: EventBus;
  threadParticipants: ThreadParticipantsRepository;
  stickersRepo: StickersRepository;
  vault: VaultWriteRepository;
  backlinks?: BacklinksWriteRepository;
  projectChat: ProjectChatReader;
  polls?: PollsRepository;
  voiceTranscribe?: VoiceTranscribeService;
  userProfiles?: UserProfileReader;
}

/** Входные параметры транзакционной отправки одного сообщения. */
export interface SendInTxParams {
  actor: { id: string; permissions: readonly string[] };
  conversationId: string;
  body: SendMessageBody;
  clientMessageId: string;
  mentionMatches: string[];
  everMentioned: string[];
  confidential: boolean;
  /** Маскировать ли содержимое десктоп-попапа по политике ADR-0064 (W15-12). */
  masked?: boolean;
  skipOcr: boolean;
  /** Можно ли рассылать `chat.project_activity` на весь состав проекта (false для restricted задач / черновиков писем). */
  broadcastProjectActivity?: boolean;
  /** Результат предтранзакционной проверки `TASK_CHAT_READER.canView` для бесед задач (#1714). */
  taskCanView?: boolean;
}

/** Результат транзакционной отправки с сырой строкой и ссылкой на задачу/письмо. */
export interface SendInTxResult {
  message: MessageRow;
  members: MemberRow[];
  replayed: boolean;
  entityRef: { type: 'task' | 'letter'; id: string } | null;
}

/**
 * Транзакционное ядро отправки сообщения (#58, #1121, #456): проверка членства,
 * идемпотентный replay, валидации, `seq`, вставка, опрос/вложения/витрина,
 * авто-`following` в `project_node`, тред-наблюдатели, `chat.message_sent`
 * и `chat.project_activity`.
 */
export async function executeSendInTx(
  deps: SendInTxDeps,
  tx: TransactionClient,
  params: SendInTxParams,
): Promise<SendInTxResult> {
  const {
    actor,
    conversationId,
    body,
    clientMessageId,
    mentionMatches,
    everMentioned,
    confidential,
    skipOcr,
  } = params;
  const userId = actor.id;
  const membership = await deps.conversations.findMembership(conversationId, userId, tx);
  if (!membership || params.taskCanView === false) {
    throw DomainException.notFound('Conversation not found');
  }

  const existing = await deps.writes.findExisting(userId, clientMessageId, tx);
  if (existing) {
    assertReplaySameConversation(existing.conversationId, conversationId);
    return {
      message: existing,
      members: await deps.conversations.listMembers([conversationId], tx),
      replayed: true,
      entityRef: null,
    };
  }

  const conversation = await deps.conversations.findTypeAndPermissions(conversationId, tx);
  if (!conversation) throw DomainException.notFound('Conversation not found');
  // В личном чате с уволенным сотрудником отправка новых сообщений заблокирована (#1686).
  await assertDirectPeerActive(deps, conversationId, conversation.type, userId, tx);
  // Опросы — инструмент группы: в личной переписке 1:1 создавать их нельзя (#1793).
  if (body.poll && conversation.type === 'direct') {
    throw new DomainException(
      ErrorCode.CHAT_POLL_DIRECT_FORBIDDEN,
      'Polls are not allowed in direct conversations',
    );
  }
  const entityRef = resolveConversationEntityRef(conversation);
  const pollDraft = body.poll ? buildPollDraft(body.poll) : null;
  const threadRootId = pollDraft === null ? (body.threadRootId ?? null) : null;
  const urgent = pollDraft === null ? (body.urgent ?? false) : false;
  if (urgent) {
    await deps.writes.lockUrgentLimit(userId, tx);
    await assertUrgentSendAllowedBy({
      conversationType: conversation.type,
      countMembers: async () => {
        if (!deps.userProfiles?.filterActiveUserIds) {
          return deps.conversations.countMembers(conversationId, tx);
        }
        const allMembers = await deps.conversations.listMembers([conversationId], tx);
        const activeIds = await deps.userProfiles.filterActiveUserIds(
          allMembers.map((m) => m.userId),
          tx,
        );
        return activeIds.length;
      },
      countUrgentSent: () =>
        deps.writes.countUrgentSentSince(userId, new Date(Date.now() - 24 * 3600 * 1000), tx),
    });
  }

  if (threadRootId === null) {
    await assertCanPostRoot(deps.projectChat, actor, membership, conversation, tx);
  }

  const threadRoot = await loadValidatedThreadRoot(deps.repo, conversationId, threadRootId, tx);
  const stickerHit =
    pollDraft === null ? await resolveSendSticker(deps.stickersRepo, body, userId, tx) : null;
  const { replySnapshot, replyOriginalRow } =
    pollDraft === null
      ? await loadReplyQuote(deps.repo, conversationId, body, tx)
      : { replySnapshot: null, replyOriginalRow: null };

  const seq = await deps.writes.allocateSeqs(conversationId, 1, tx);
  const inserted = await deps.writes.insertMessage(
    {
      id: randomUUID(),
      conversationId,
      seq,
      authorId: userId,
      clientMessageId,
      text: pollDraft?.question ?? body.text,
      textFormat: pollDraft === null ? (body.textFormat ?? 'plain') : 'plain',
      replyToId: pollDraft === null ? (body.replyToId ?? null) : null,
      replySnapshot,
      threadRootId,
      fwd: null,
      urgent,
      mentionedUserIds: mentionMatches,
      everMentionedUserIds: pollDraft === null ? everMentioned : [],
      createdAt: new Date(),
      kind: pollDraft === null ? 'text' : 'poll',
      payload: pollDraft === null ? null : buildPollBlock(pollDraft),
    },
    tx,
  );
  if (!inserted) {
    const raced = await deps.writes.findExisting(userId, clientMessageId, tx);
    if (!raced) throw new Error('send: ON CONFLICT returned nothing and no existing row');
    return {
      message: raced,
      members: await deps.conversations.listMembers([conversationId], tx),
      replayed: true,
      entityRef: null,
    };
  }

  if (pollDraft !== null) {
    if (!deps.polls) throw new Error('MessagesService: PollsRepository is not available');
    await deps.polls.createForMessage(tx, inserted.id, pollDraft, userId);
  }
  const attachmentsForMessage = await attachSendFiles(
    {
      stickersRepo: deps.stickersRepo,
      writes: deps.writes,
      voiceTranscribe: deps.voiceTranscribe,
      eventBus: deps.eventBus,
    },
    {
      messageId: inserted.id,
      userId,
      body,
      isPoll: pollDraft !== null,
      stickerHit,
      skipOcr: skipOcr || confidential,
    },
    tx,
  );
  await deps.vault.applyMessageSent(
    tx,
    inserted,
    attachmentsForMessage,
    pollDraft === null ? body.text : '',
  );
  if (pollDraft === null && deps.backlinks) {
    await deps.backlinks.applySent(tx, inserted, body.text, userId);
  }
  if (pollDraft === null && stickerHit === null) {
    await deps.drafts.clearDraft(conversationId, userId, tx);
  }
  await deps.memberships.unsnooze(conversationId, userId, tx);
  await deps.memberships.revealHidden(conversationId, tx);
  // В3 (#456): автор и @упомянутые в чате папки автоматически включают «Следить».
  if (
    conversation.type === 'project_node' &&
    typeof deps.memberships.setFollowingMany === 'function'
  ) {
    await deps.memberships.setFollowingMany(conversationId, [userId, ...mentionMatches], true, tx);
  }
  if (threadRootId === null) {
    await deps.writes.touchLastMessageAt(conversationId, tx);
    if (conversation.type === 'project_channel') {
      await applyRootPostAuthorWatch(deps.threadParticipants, { rootId: inserted.id, userId }, tx);
    }
  } else {
    await applyThreadReplyEffects(
      { repo: deps.repo, threadParticipants: deps.threadParticipants, eventBus: deps.eventBus },
      { userId, conversationId, threadRootId, threadRoot, inserted },
      tx,
    );
  }
  await addMentionWatchers(
    deps.threadParticipants,
    tx,
    threadRootId ?? inserted.id,
    mentionMatches,
    userId,
    inserted.seq,
  );

  const members = await deps.conversations.listMembers([conversationId], tx);
  const payloadMessage =
    pollDraft === null
      ? await deps.mapper.toFreshDto(inserted, {
          viewerId: userId,
          members,
          replyOriginal: replyOriginalRow,
          attachments: attachmentsForMessage,
          tx,
        })
      : null;
  await emitMessageSentEvent(deps.eventBus, tx, {
    conversationId,
    conversationType: conversation.type,
    ...(conversation.type === 'task' && conversation.taskId ? { taskId: conversation.taskId } : {}),
    inserted,
    userId,
    threadRootId,
    urgent,
    mentionMatches,
    payloadMessage,
    masked: params.masked ?? confidential,
  });
  if (conversation.projectId && !confidential) {
    let audience: string[] | null = null;
    if (
      params.broadcastProjectActivity !== false &&
      typeof deps.projectChat?.roster === 'function'
    ) {
      const roster = await deps.projectChat.roster(conversation.projectId, tx);
      if (roster) audience = activeProjectRosterIds(roster);
    } else if (params.broadcastProjectActivity === false) {
      // Незарегистрированное письмо или задача ограниченного типа: уведомляем
      // только фактических участников беседы без раскрытия факта активности посторонним (#456).
      audience = members.map((member) => member.userId);
    }
    if (audience && audience.length > 0) {
      await emitProjectActivityEvent(deps.eventBus, tx, {
        projectId: conversation.projectId,
        conversationId,
        actorId: userId,
        audience,
      });
    }
  }
  return { message: inserted, members, replayed: false, entityRef };
}
