import { CHAT_EVENTS, CHAT_SYSTEM_AUTHOR_ID, ErrorCode } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { FileStorage } from '../../../core/ports/file-storage.port.js';
import type { LetterChatReader } from '../../correspondence/ports/letter-chat-reader.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import type { ConversationMembersRepository } from '../conversations/conversation-members.repository.js';
import type {
  ConversationsRepository,
  MemberRow,
} from '../conversations/conversations.repository.js';
import { addMentionWatchers } from './mentions.js';
import type { MessageDtoMapper } from './message-dto.mapper.js';
import { buildForwardIdempotencyKeys } from './message-forward-replay.helper.js';
import type { MessageRow } from './message-row.js';
import type { MessagesRepository } from './messages.repository.js';
import type { MessagesWriteRepository } from './messages-write.repository.js';
import { isConfidentialConversation, type ForwardMessageDraft } from './messages-send-prepare.js';
import type { ThreadParticipantsRepository } from './thread-participants.repository.js';

/** Внутренний сигнал повтора транзакции, если целевой чат стал конфиденциальным между pre-tx и `tx` и требуется клонирование вложений (#2006). */
export class ForwardAttachmentCloneRetryError extends Error {
  constructor() {
    super('Forward target became confidential; retry with cloned attachments');
    this.name = 'ForwardAttachmentCloneRetryError';
  }
}

/** Собирает уникальные `fileId` и `thumbFileId` не-стикерных вложений для изоляции доменов приватности (#2006). */
export function collectNonStickerFileIds(
  attachments: readonly { kind: string; fileId: string; thumbFileId?: string | null }[],
): string[] {
  const ids = new Set<string>();
  for (const att of attachments) {
    if (att.kind === 'sticker') continue;
    ids.add(att.fileId);
    if (att.thumbFileId) ids.add(att.thumbFileId);
  }
  return [...ids];
}

/**
 * Предварительно клонирует вложения пересылки ДО открытия транзакции `tx` (без S3 I/O в `tx`, #2006),
 * если пересылка идёт из открытой беседы в конфиденциальную/секретную (или принудительно на повторе).
 * Клонирование запускается строго после проверки предварительного членства в обеих беседах и
 * выборки сообщений строго из `sourceConversationId` (без IDOR и лишних копий для посторонних).
 */
export async function prepareForwardClonedAttachments(params: {
  conversations: Pick<
    ConversationsRepository,
    'findMembership' | 'findLetterId' | 'findTaskId' | 'findTypeAndPermissions'
  >;
  messages: Pick<MessagesRepository, 'findForwardSources' | 'attachmentsFor'>;
  writes?: Pick<MessagesWriteRepository, 'findExistingByKeys'>;
  fileStorage?: Pick<FileStorage, 'clone'>;
  letterChat?: Pick<LetterChatReader, 'textDeniedLetterIds'>;
  taskChat?: Pick<TaskChatReader, 'confidentialTaskIds'>;
  projectReader?: Pick<ProjectReader, 'knowledgeStates'>;
  userId: string;
  sourceConversationId: string;
  targetConversationId: string;
  messageIds: readonly string[];
  idempotencyKey?: string;
  baseKey?: string;
  forceIsolate?: boolean;
  /** Уже созданные клоны из предыдущей попытки (переиспользуются при ретрае, #2006). */
  existingClones?: ReadonlyMap<string, string>;
}): Promise<Map<string, string>> {
  if (params.sourceConversationId === params.targetConversationId) return new Map();

  let shouldIsolate = params.forceIsolate === true;
  if (!shouldIsolate) {
    const targetConf = await isConfidentialConversation(
      params.conversations,
      params.letterChat,
      params.taskChat,
      params.targetConversationId,
      undefined,
      params.projectReader,
    );
    if (!targetConf) return new Map();
    const sourceConf = await isConfidentialConversation(
      params.conversations,
      params.letterChat,
      params.taskChat,
      params.sourceConversationId,
      undefined,
      params.projectReader,
    );
    shouldIsolate = !sourceConf;
  }
  if (!shouldIsolate) return new Map();

  const [targetMember, sourceMember] = await Promise.all([
    params.conversations.findMembership(params.targetConversationId, params.userId),
    params.conversations.findMembership(params.sourceConversationId, params.userId),
  ]);
  if (!targetMember || !sourceMember) return new Map();

  if (
    typeof params.messages.findForwardSources !== 'function' ||
    typeof params.messages.attachmentsFor !== 'function'
  ) {
    return new Map();
  }
  const sources = await params.messages.findForwardSources(params.sourceConversationId, [
    ...params.messageIds,
  ]);
  if (sources.length === 0) return new Map();

  const attachments = await params.messages.attachmentsFor(sources.map((s) => s.id));
  const idsToClone = collectNonStickerFileIds(attachments).filter(
    (id) => !params.existingClones?.has(id),
  );
  if (idsToClone.length === 0) return new Map();

  // При наличии `Idempotency-Key` проверяем, не зафиксирован ли replay — чтобы не создавать лишние клоны (#2006).
  if (params.idempotencyKey && params.baseKey && params.writes?.findExistingByKeys) {
    const keys = buildForwardIdempotencyKeys(params.baseKey, params.messageIds.length);
    const existing = await params.writes.findExistingByKeys(params.userId, keys);
    if (existing.length > 0) return new Map();
  }

  if (typeof params.fileStorage?.clone !== 'function') {
    throw new DomainException(
      ErrorCode.CHAT_CONFIDENTIAL_FORWARD_FORBIDDEN,
      'Attachment isolation is unavailable for confidential target',
    );
  }
  return params.fileStorage.clone(idsToClone, params.userId);
}

/**
 * Проверяет внутри `tx`, что все не-стикерные вложения пересылаемых сообщений изолированы
 * в `clonedFileIds`, и возвращает карту срезов `sourceMessageId → Map<oldId, newId>`
 * (исключает O(M×F) передачу всей карты на каждое сообщение). При гонке инициирует
 * повтор (`attempt === 0`) либо отклоняет запрос fail-closed (#2006).
 */
export async function assertClonedAttachmentsComplete(
  messages: Pick<MessagesRepository, 'attachmentsFor'>,
  sourceMessageIds: readonly string[],
  clonedFileIds: ReadonlyMap<string, string>,
  attempt: number,
  tx: TransactionClient,
): Promise<Map<string, Map<string, string>>> {
  const perMessage = new Map<string, Map<string, string>>();
  if (sourceMessageIds.length === 0) return perMessage;
  const srcAtts = await messages.attachmentsFor([...sourceMessageIds], tx);
  for (const att of srcAtts) {
    if (att.kind === 'sticker') continue;
    const clonedFileId = clonedFileIds.get(att.fileId);
    const clonedThumbId = att.thumbFileId ? clonedFileIds.get(att.thumbFileId) : undefined;
    if (!clonedFileId || (att.thumbFileId && !clonedThumbId)) {
      if (attempt === 0) throw new ForwardAttachmentCloneRetryError();
      throw new DomainException(
        ErrorCode.CHAT_CONFIDENTIAL_FORWARD_FORBIDDEN,
        'Attachment isolation failed for confidential target',
      );
    }
    let msgMap = perMessage.get(att.messageId);
    if (!msgMap) {
      msgMap = new Map<string, string>();
      perMessage.set(att.messageId, msgMap);
    }
    msgMap.set(att.fileId, clonedFileId);
    if (att.thumbFileId && clonedThumbId) {
      msgMap.set(att.thumbFileId, clonedThumbId);
    }
  }
  return perMessage;
}

/**
 * Завершает транзакцию пересылки: обновляет тред/активность, снимает snooze/hidden,
 * собирает вложения и публикует `chat.message_sent` для каждой созданной копии (#2006, I5).
 */
export async function finalizeForwardedBatch(
  deps: {
    messages: Pick<MessagesRepository, 'findByIdInConversation' | 'attachmentsFor'>;
    writes: Pick<MessagesWriteRepository, 'touchLastMessageAt'>;
    conversations: Pick<ConversationsRepository, 'listMembers'>;
    memberships: Pick<ConversationMembersRepository, 'unsnooze' | 'revealHidden'>;
    threadParticipants: Pick<ThreadParticipantsRepository, 'upsert'>;
    mapper: Pick<MessageDtoMapper, 'toFreshDto'>;
    eventBus: Pick<EventBus, 'emit'>;
  },
  ctx: {
    targetConversationId: string;
    conversationType: string;
    /** ID задачи, если пересылка идёт в беседу `type === 'task'` (#2028). */
    taskId?: string | null;
    userId: string;
    baseKey: string;
    threadRootId: string | null;
    priorThreadReplies: number;
    drafts: readonly ForwardMessageDraft[];
    created: readonly MessageRow[];
    commentMentions: readonly string[];
    masked: boolean;
  },
  tx: TransactionClient,
): Promise<{ rows: MessageRow[]; members: MemberRow[] }> {
  const {
    targetConversationId,
    conversationType,
    taskId,
    userId,
    baseKey,
    threadRootId,
    priorThreadReplies,
    drafts,
    created,
    commentMentions,
    masked,
  } = ctx;

  if (threadRootId !== null) {
    const root = await deps.messages.findByIdInConversation(targetConversationId, threadRootId, tx);
    if (root && root.authorId !== CHAT_SYSTEM_AUTHOR_ID) {
      await deps.threadParticipants.upsert(threadRootId, root.authorId, 'author', tx);
    }
    await deps.threadParticipants.upsert(threadRootId, userId, 'replier', tx);
    const commentIdx = drafts.findIndex((d) => d.fwd === null);
    await addMentionWatchers(
      deps.threadParticipants,
      tx,
      threadRootId,
      [...commentMentions],
      userId,
      commentIdx >= 0 ? created[commentIdx]?.seq : undefined,
    );
    if (priorThreadReplies === 0) {
      await deps.eventBus.emit(
        tx,
        CHAT_EVENTS.THREAD_CREATED,
        { conversationId: targetConversationId, threadRootId, messageId: created[0]!.id },
        { actorId: userId, aggregateType: 'conversation', aggregateId: targetConversationId },
      );
    }
  } else {
    await deps.writes.touchLastMessageAt(targetConversationId, tx);
    if (conversationType === 'project_channel') {
      for (const row of created) {
        await deps.threadParticipants.upsert(row.id, userId, 'author', tx);
      }
    }
  }
  await deps.memberships.unsnooze(targetConversationId, userId, tx);
  await deps.memberships.revealHidden(targetConversationId, tx);

  const members = await deps.conversations.listMembers([targetConversationId], tx);
  const copyAttachments = await deps.messages.attachmentsFor(
    created.map((row) => row.id),
    tx,
  );
  const attachmentsByMessage = new Map<string, typeof copyAttachments>();
  for (const attachment of copyAttachments) {
    const list = attachmentsByMessage.get(attachment.messageId) ?? [];
    list.push(attachment);
    attachmentsByMessage.set(attachment.messageId, list);
  }
  for (const row of created) {
    const payloadMessage = await deps.mapper.toFreshDto(row, {
      viewerId: userId,
      members,
      replyOriginal: null,
      attachments: attachmentsByMessage.get(row.id) ?? [],
      tx,
    });
    await deps.eventBus.emit(
      tx,
      CHAT_EVENTS.MESSAGE_SENT,
      {
        conversationId: targetConversationId,
        conversationType,
        ...(taskId ? { taskId } : {}),
        messageId: row.id,
        seq: Number(row.seq),
        authorId: userId,
        threadRootId,
        forwarded: row.clientMessageId !== `${baseKey}:c`,
        mentionedUserIds: row.clientMessageId === `${baseKey}:c` ? [...commentMentions] : [],
        message: payloadMessage,
        ...(masked ? { masked: true } : {}),
      },
      { actorId: userId, aggregateType: 'conversation', aggregateId: targetConversationId },
    );
  }
  return { rows: [...created], members };
}

/** Компенсационное удаление не привязанных к коммиту клонов после отката, replay или частичного удаления пачки (#2006). */
export async function cleanupOrphanedForwardClones(
  fileStorage: Pick<FileStorage, 'remove'> | undefined,
  clonedFileIds: ReadonlyMap<string, string>,
  committedCloneIds: ReadonlySet<string>,
  warn?: (meta: Record<string, unknown>, message: string) => void,
): Promise<void> {
  if (clonedFileIds.size === 0 || !fileStorage?.remove) return;
  const orphanedIds = [...clonedFileIds.values()].filter((id) => !committedCloneIds.has(id));
  if (orphanedIds.length === 0) return;
  await fileStorage.remove(orphanedIds).catch((cleanupErr: unknown) => {
    warn?.(
      { err: cleanupErr, orphanedCount: orphanedIds.length, orphanedIds },
      'Не удалось удалить клонированные вложения после отката или replay пересылки',
    );
  });
}
