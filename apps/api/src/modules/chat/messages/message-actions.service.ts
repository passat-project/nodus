import { Inject, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { ForwardMessagesBody } from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import { EventBus } from '../../../core/events/event-bus.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { FILE_STORAGE, type FileStorage } from '../../../core/ports/file-storage.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  ConversationsRepository,
  type MemberRow,
} from '../conversations/conversations.repository.js';
import { ConversationMembersRepository } from '../conversations/conversation-members.repository.js';
import {
  PROJECT_CHAT_READER,
  type ProjectActor,
  type ProjectChatReader,
} from '../../projects/ports/project-reader.port.js';
import {
  LETTER_CHAT_READER,
  type LetterChatReader,
} from '../../correspondence/ports/letter-chat-reader.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { assertDirectPeerActive } from './direct-peer-guard.js';
import {
  CALENDAR_PRIVACY_READER,
  type CalendarPrivacyReader,
} from '../../calendar/ports/calendar-privacy-reader.port.js';
import { assertForwardSourcesAllowed, buildForwardDrafts } from './messages-send-prepare.js';
import {
  assertForwardConversationsAllowed,
  ForwardPrivacyRetryError,
} from './message-forward-privacy.helper.js';
import {
  assertClonedAttachmentsComplete,
  cleanupOrphanedForwardClones,
  finalizeForwardedBatch,
  ForwardAttachmentCloneRetryError,
  prepareForwardClonedAttachments,
} from './message-forward-attachments.helper.js';
import { findForwardReplay, prepareForwardPreTx } from './message-forward-replay.helper.js';
import {
  assertForwardTargetWritable,
  insertForwardedDrafts,
} from './message-forward-write.helper.js';
import { MessageDtoMapper } from './message-dto.mapper.js';
import type { MessageRow } from './message-row.js';
import { MessagesRepository } from './messages.repository.js';
import { MessagesWriteRepository } from './messages-write.repository.js';
import { ThreadParticipantsRepository } from './thread-participants.repository.js';
import { BacklinksWriteRepository } from '../backlinks/backlinks-write.repository.js';
import { VaultWriteRepository } from '../vault/vault-write.repository.js';

/**
 * Пересылка сообщений (серверные копии одним запросом, replay по
 * идемпотентному ключу). Имя класса историческое (действия над
 * сообщениями): закрепы, реакции и наблюдение трэдов выделены в
 * MessagePinsService / MessageReactionsService / ThreadWatchService (I5);
 * watch-toggle и состояния ранее перенесены сюда из MessagesService (#100).
 */
@Injectable()
export class MessageActionsService {
  constructor(
    private readonly messages: MessagesRepository,
    private readonly writes: MessagesWriteRepository,
    private readonly conversations: ConversationsRepository,
    private readonly memberships: ConversationMembersRepository,
    private readonly mapper: MessageDtoMapper,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
    private readonly threadParticipants: ThreadParticipantsRepository,
    private readonly vault: VaultWriteRepository,
    @Inject(PROJECT_CHAT_READER) private readonly projectChat: ProjectChatReader,
    // #1264 (ADR-0050): запрет пересылки из конфиденциальных бесед писем/задач наружу.
    @Optional() @Inject(LETTER_CHAT_READER) private readonly letterChat?: LetterChatReader,
    @Optional() @Inject(TASK_CHAT_READER) private readonly taskChat?: TaskChatReader,
    // #1395: синхронная запись обратных ссылок при пересылке (копии + комментарий).
    @Optional() private readonly backlinks?: BacklinksWriteRepository,
    // #1709 (ADR-0050): проверка секретности проекта беседы при пересылке.
    @Optional() @Inject(PROJECT_READER) private readonly projectReader?: ProjectReader,
    // W15-12 (ADR-0064): проверка приватных встреч календаря для маскирования десктоп-попапов.
    @Optional()
    @Inject(CALENDAR_PRIVACY_READER)
    private readonly calendarPrivacy?: CalendarPrivacyReader,
    // #2006 (ADR-0050): клонирование вложений при пересылке из открытых бесед в секретные/конфиденциальные.
    @Optional() @Inject(FILE_STORAGE) private readonly fileStorage?: FileStorage,
    @Optional() private readonly logger?: PinoLogger,
  ) {
    this.logger?.setContext(MessageActionsService.name);
  }

  // ===== Пересылка =====

  /**
   * Пересылка одним запросом (одна транзакция): комментарий первым, затем
   * копии в порядке messageIds; seq и createdAt монотонны в блоке (мок:
   * now+i мс — сохраняем, иначе идентичные метки ломают сортировку ленты).
   * Копии: новый id, author=пересылающий, forwardedFrom=оригинальный автор,
   * текст копируется, вложения — по ссылке внутри одного домена приватности
   * либо клонируются через `FILE_STORAGE.clone` с обнулением `transcript_*`
   * при пересылке из открытых бесед в секретные/конфиденциальные (#2006).
   */
  async forward(
    actor: ProjectActor,
    targetConversationId: string,
    body: ForwardMessagesBody,
    idempotencyKey: string | undefined,
  ): Promise<{ rows: MessageRow[]; members: MemberRow[] }> {
    const userId = actor.id;
    const baseKey = idempotencyKey ?? randomUUID();
    const { assertAiVisible, commentMentions, masked } = await prepareForwardPreTx(
      {
        conversations: this.conversations,
        userProfiles: this.userProfiles,
        letterChat: this.letterChat,
        taskChat: this.taskChat,
        projectChat: this.projectChat,
        projectReader: this.projectReader,
        calendarPrivacy: this.calendarPrivacy,
      },
      { actor, targetConversationId, body },
    );

    let extraProjectIds: readonly string[] = [];
    let forceIsolate = false;
    const clonedFileIds = new Map<string, string>();
    let committedCloneIds: ReadonlySet<string> = new Set();
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const freshClones = await prepareForwardClonedAttachments({
          conversations: this.conversations,
          messages: this.messages,
          writes: this.writes,
          fileStorage: this.fileStorage,
          letterChat: this.letterChat,
          taskChat: this.taskChat,
          projectReader: this.projectReader,
          userId,
          sourceConversationId: body.sourceConversationId,
          targetConversationId,
          messageIds: body.messageIds,
          idempotencyKey,
          baseKey,
          forceIsolate,
          existingClones: clonedFileIds,
        });
        for (const [oldId, newId] of freshClones) clonedFileIds.set(oldId, newId);

        try {
          const txOutcome = await this.txRunner.run(async (tx) => {
            const membership = await this.conversations.findMembership(
              targetConversationId,
              userId,
              tx,
            );
            if (!membership) throw DomainException.notFound('Conversation not found');

            const replayed = await findForwardReplay(
              { writes: this.writes, conversations: this.conversations },
              userId,
              targetConversationId,
              baseKey,
              body,
              tx,
            );
            if (replayed) {
              await assertAiVisible(tx);
              return { result: replayed, usedCloneIds: new Set<string>() };
            }

            if (!(await this.conversations.findMembership(body.sourceConversationId, userId, tx))) {
              throw DomainException.notFound('Conversation not found');
            }
            const forwardPolicy = await assertForwardConversationsAllowed({
              conversations: this.conversations,
              letterChat: this.letterChat,
              taskChat: this.taskChat,
              projectReader: this.projectReader,
              sourceConversationId: body.sourceConversationId,
              targetConversationId,
              tx,
              extraProjectIds,
              allowRetry: attempt === 0,
            });
            const conversation =
              forwardPolicy.targetConversation ??
              (await this.conversations.findTypeAndPermissions(targetConversationId, tx));
            if (!conversation) throw DomainException.notFound('Conversation not found');
            await assertDirectPeerActive(
              { conversations: this.conversations, userProfiles: this.userProfiles },
              targetConversationId,
              conversation.type,
              userId,
              tx,
            );
            const threadRootId = body.threadRootId ?? null;
            await assertForwardTargetWritable(
              { projectChat: this.projectChat, messages: this.messages },
              {
                targetConversationId,
                conversation,
                membershipRole: membership.role,
                actor,
                threadRootId,
              },
              tx,
            );

            const sources = await this.messages.findForwardSources(
              body.sourceConversationId,
              body.messageIds,
              tx,
            );
            assertForwardSourcesAllowed(sources);
            const isolateAttachments =
              !forwardPolicy.sourceConfidential && forwardPolicy.targetConfidential;
            const perMessageFileIdMap = isolateAttachments
              ? await assertClonedAttachmentsComplete(
                  this.messages,
                  sources.map((s) => s.id),
                  clonedFileIds,
                  attempt,
                  tx,
                )
              : undefined;
            const drafts = buildForwardDrafts(sources, body.comment, body.commentFormat);
            if (drafts.length === 0) throw DomainException.notFound('No messages to forward');

            const priorThreadReplies =
              threadRootId !== null
                ? await this.messages.countAllThreadReplies(threadRootId, tx)
                : -1;

            const inserted = await insertForwardedDrafts(
              {
                writes: this.writes,
                conversations: this.conversations,
                vault: this.vault,
                backlinks: this.backlinks,
              },
              {
                targetConversationId,
                userId,
                baseKey,
                body,
                drafts,
                commentMentions,
                threadRootId,
                isolateAttachments,
                targetConfidential: forwardPolicy.targetConfidential,
                perMessageFileIdMap,
              },
              tx,
            );
            if (inserted.kind === 'raced') {
              return { result: inserted.result, usedCloneIds: new Set<string>() };
            }

            const finalized = await finalizeForwardedBatch(
              {
                messages: this.messages,
                writes: this.writes,
                conversations: this.conversations,
                memberships: this.memberships,
                threadParticipants: this.threadParticipants,
                mapper: this.mapper,
                eventBus: this.eventBus,
              },
              {
                targetConversationId,
                conversationType: conversation.type,
                taskId: conversation.type === 'task' ? conversation.taskId : null,
                userId,
                baseKey,
                threadRootId,
                priorThreadReplies,
                drafts,
                created: inserted.rows,
                commentMentions,
                masked: masked || forwardPolicy.targetConfidential,
              },
              tx,
            );
            const usedCloneIds = new Set<string>();
            if (perMessageFileIdMap) {
              for (const msgMap of perMessageFileIdMap.values()) {
                for (const id of msgMap.values()) usedCloneIds.add(id);
              }
            }
            return { result: finalized, usedCloneIds };
          });
          // Набор реально привязанных клонов фиксируется строго ПОСЛЕ успешного COMMIT (#2006).
          committedCloneIds = txOutcome.usedCloneIds;
          return txOutcome.result;
        } catch (err) {
          if (attempt === 0 && err instanceof ForwardPrivacyRetryError) {
            extraProjectIds = err.extraProjectIds;
            continue;
          }
          if (attempt === 0 && err instanceof ForwardAttachmentCloneRetryError) {
            forceIsolate = true;
            continue;
          }
          throw err;
        }
      }
      throw DomainException.conflict('Forward failed after retry');
    } finally {
      await cleanupOrphanedForwardClones(
        this.fileStorage,
        clonedFileIds,
        committedCloneIds,
        (meta, msg) => this.logger?.warn(meta, msg),
      );
    }
  }
}
