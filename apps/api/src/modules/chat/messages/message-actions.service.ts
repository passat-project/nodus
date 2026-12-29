import { Inject, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { ForwardMessagesBody } from '@nodus/contracts';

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
import { assertConversationVisibleForAi } from '../conversations/conversation-ai-privacy.js';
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
import { loadValidatedThreadRoot } from './messages-send-guards.js';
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
  finalizeForwardedBatch,
  ForwardAttachmentCloneRetryError,
  prepareForwardClonedAttachments,
} from './message-forward-attachments.helper.js';
import { resolveChatPopupMasked } from './conversation-popup-mask.helper.js';
import { findForwardReplay } from './message-forward-replay.helper.js';
import { buildForwardCopyOpts, insertForwardedDrafts } from './message-forward-write.helper.js';
import { assertTaskConversationsAccess } from './task-conversation-access.helper.js';
import { can, parsePermissions } from '../permissions.js';
import { MessageDtoMapper } from './message-dto.mapper.js';
import { resolveMentionTargets } from './mentions.js';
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
  ) {}

  // ===== Пересылка =====

  /**
   * Пересылка одним запросом (одна транзакция): комментарий первым, затем
   * копии в порядке messageIds; seq и createdAt монотонны в блоке (мок:
   * now+i мс — сохраняем, иначе идентичные метки ломают сортировку ленты).
   * Копии: новый id, author=пересылающий, forwardedFrom=оригинальный автор,
   * текст копируется, вложения — по ссылке (file_id), реакции/цитата — нет.
   */
  async forward(
    actor: ProjectActor,
    targetConversationId: string,
    body: ForwardMessagesBody,
    idempotencyKey: string | undefined,
  ): Promise<{ rows: MessageRow[]; members: MemberRow[] }> {
    const userId = actor.id;
    const baseKey = idempotencyKey ?? randomUUID();
    // Синхронная проверка видимости задач для обеих бесед (источника и цели) ДО tx (#1714).
    await assertTaskConversationsAccess(
      this.conversations,
      this.taskChat,
      [targetConversationId, body.sourceConversationId],
      actor,
    );
    // Облачный контур ИИ (ADR-0044/0050, #2006): секретные и конфиденциальные беседы невидимы (404 без оракула).
    const aiReaders = {
      letterChat: this.letterChat,
      taskChat: this.taskChat,
      projectReader: this.projectReader,
    };
    const assertAiVisible = async (tx?: Parameters<typeof assertConversationVisibleForAi>[3]) => {
      await assertConversationVisibleForAi(this.conversations, targetConversationId, aiReaders, tx);
      if (body.sourceConversationId !== targetConversationId) {
        await assertConversationVisibleForAi(
          this.conversations,
          body.sourceConversationId,
          aiReaders,
          tx,
        );
      }
    };
    await assertAiVisible();
    // Упоминания сопроводительного текста (#239): резолв ДО tx (как send) —
    // копии пересланных сообщений уведомлений не порождают (канон Telegram:
    // пересылка не пингает упомянутых оригинала).
    const commentMentions =
      body.comment !== undefined
        ? await resolveMentionTargets(
            this.userProfiles,
            this.conversations,
            targetConversationId,
            body.comment,
            userId,
          )
        : [];
    // Вычисляем `masked` ДО открытия транзакции `tx`, чтобы порты задач и календаря не занимали
    // второе соединение пула поверх активного `$transaction` (docs/gotchas/database.md).
    const masked = await resolveChatPopupMasked({
      conversations: this.conversations,
      letterChat: this.letterChat,
      taskChat: this.taskChat,
      projectReader: this.projectReader,
      calendarPrivacy: this.calendarPrivacy,
      conversationId: targetConversationId,
    });

    let extraProjectIds: readonly string[] = [];
    let forceIsolate = false;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      // Изоляция вложений при переходе «открытая → секретная/конфиденциальная» строго ДО tx (#2006).
      const clonedFileIds = await prepareForwardClonedAttachments({
        conversations: this.conversations,
        messages: this.messages,
        fileStorage: this.fileStorage,
        letterChat: this.letterChat,
        taskChat: this.taskChat,
        projectReader: this.projectReader,
        userId,
        sourceConversationId: body.sourceConversationId,
        targetConversationId,
        messageIds: body.messageIds,
        forceIsolate,
      });
      let committedWithClones = false;
      try {
        const result = await this.txRunner.run(async (tx) => {
          const membership = await this.conversations.findMembership(
            targetConversationId,
            userId,
            tx,
          );
          if (!membership) throw DomainException.notFound('Conversation not found');

          // Быстрый replay (как send): тот же ключ уже зафиксирован — копии и
          // побочные эффекты сделаны, отдаём их же (crash-окно между Redis-
          // реплеем и фиксацией закрывает БД, а не 500 на ON CONFLICT).
          const replayed = await findForwardReplay(
            { writes: this.writes, conversations: this.conversations },
            userId,
            targetConversationId,
            baseKey,
            body,
            tx,
          );
          if (replayed) return replayed;

          // Членство в исходной беседе обязательно: иначе пересылка читает чужое.
          if (!(await this.conversations.findMembership(body.sourceConversationId, userId, tx))) {
            throw DomainException.notFound('Conversation not found');
          }
          // Повторная проверка в tx для облачного ИИ (закрывает TOCTOU, ADR-0044/0050, #2006).
          await assertAiVisible(tx);
          // ADR-0050 (#1264, #1269, #2006): запрет выноса сообщений из секретного проекта или
          // конфиденциальной беседы наружу под каноническими блокировками FOR SHARE.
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
          // Запрет пересылки в личный чат с уволенным сотрудником (симметрично send, #1686).
          await assertDirectPeerActive(
            { conversations: this.conversations, userProfiles: this.userProfiles },
            targetConversationId,
            conversation.type,
            userId,
            tx,
          );
          const permissions = parsePermissions(conversation.permissions);
          const threadRootId = body.threadRootId ?? null;

          if (threadRootId === null) {
            // Канал проекта (AUD-003, как send): корневые посты — руководство
            // проекта и держатели project.channel.post; матрица беседы этих ролей
            // не знает. Треды канала открыты всем участникам — без проверки.
            const allowed =
              conversation.type === 'project_channel' && conversation.projectId
                ? await this.projectChat.canPost(conversation.projectId, actor, tx)
                : can(membership.role as 'owner' | 'admin' | 'member', permissions, 'post');
            if (!allowed) {
              throw DomainException.forbidden('Posting in this conversation requires permission');
            }
          } else {
            // Цель в треде: корень обязан быть этой беседы, корнем и не системной строкой (#733).
            await loadValidatedThreadRoot(this.messages, targetConversationId, threadRootId, tx);
          }

          const sources = await this.messages.findForwardSources(
            body.sourceConversationId,
            body.messageIds,
            tx,
          );
          assertForwardSourcesAllowed(sources);
          const isolateAttachments =
            !forwardPolicy.sourceConfidential && forwardPolicy.targetConfidential;
          if (isolateAttachments) {
            await assertClonedAttachmentsComplete(
              this.messages,
              sources.map((s) => s.id),
              clonedFileIds,
              attempt,
              tx,
            );
          }
          const drafts = buildForwardDrafts(sources, body.comment, body.commentFormat);
          if (drafts.length === 0) throw DomainException.notFound('No messages to forward');

          // Тред: фиксируем «было ли до нас» до вставок (лок беседы уже сериализовал).
          let priorThreadReplies = -1;
          if (threadRootId !== null) {
            priorThreadReplies = await this.messages.countAllThreadReplies(threadRootId, tx);
          }

          const copyOpts = buildForwardCopyOpts(
            isolateAttachments,
            forwardPolicy.targetConfidential,
            clonedFileIds,
            userId,
          );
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
              copyOpts,
            },
            tx,
          );
          if (inserted.kind === 'raced') return inserted.result;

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
              userId,
              baseKey,
              threadRootId,
              priorThreadReplies,
              drafts,
              created: inserted.rows,
              commentMentions,
              masked,
            },
            tx,
          );
          committedWithClones = isolateAttachments && clonedFileIds.size > 0;
          return finalized;
        });
        return result;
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
      } finally {
        if (!committedWithClones && clonedFileIds.size > 0 && this.fileStorage?.remove) {
          await this.fileStorage.remove([...clonedFileIds.values()]).catch(() => undefined);
        }
      }
    }
    throw DomainException.conflict('Forward failed after retry');
  }
}
