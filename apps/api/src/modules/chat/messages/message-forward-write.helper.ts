import { randomUUID } from 'node:crypto';
import type { ForwardMessagesBody } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { LetterChatReader } from '../../correspondence/ports/letter-chat-reader.port.js';
import type { ProjectActor, ProjectChatReader } from '../../projects/ports/project-reader.port.js';
import type { TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import type { BacklinksWriteRepository } from '../backlinks/backlinks-write.repository.js';
import type {
  ConversationsRepository,
  MemberRow,
} from '../conversations/conversations.repository.js';
import { can, parsePermissions } from '../permissions.js';
import type { VaultWriteRepository } from '../vault/vault-write.repository.js';
import { mentionTokenIds } from './mentions.js';
import { findForwardReplay } from './message-forward-replay.helper.js';
import type { MessageRow } from './message-row.js';
import type { MessagesRepository } from './messages.repository.js';
import { loadValidatedThreadRoot } from './messages-send-guards.js';
import type { ForwardMessageDraft } from './messages-send-prepare.js';
import type { MessagesWriteRepository } from './messages-write.repository.js';

/** Состояние приватности задачи/письма под `FOR SHARE` (#2006). */
export interface EntityPrivacyState {
  projectId: string | null;
  confidential: boolean;
  deleted: boolean;
}

/** Читает состояния задач под `ORDER BY id ASC FOR SHARE` (с фолбэком для упрощённых unit-моков). */
export async function loadTasksPrivacyLocked(
  taskIds: readonly string[],
  taskChat:
    | Pick<TaskChatReader, 'confidentialTaskIds' | 'projectIdAndClosed' | 'forwardPrivacyStates'>
    | undefined,
  tx: TransactionClient,
): Promise<Map<string, EntityPrivacyState>> {
  const unique = [...new Set(taskIds)].sort();
  if (unique.length === 0 || !taskChat) return new Map();
  if (typeof taskChat.forwardPrivacyStates === 'function') {
    return taskChat.forwardPrivacyStates(unique, tx);
  }
  const denied = taskChat.confidentialTaskIds
    ? await taskChat.confidentialTaskIds(unique, tx)
    : new Set(unique);
  const map = new Map<string, EntityPrivacyState>();
  for (const id of unique) {
    const st = taskChat.projectIdAndClosed ? await taskChat.projectIdAndClosed(id, tx) : null;
    if (st) {
      map.set(id, {
        projectId: st.projectId,
        confidential: denied.has(id),
        deleted: st.deleted !== false,
      });
    } else if (!denied.has(id)) {
      map.set(id, { projectId: null, confidential: false, deleted: false });
    }
  }
  return map;
}

/** Читает состояния писем под `ORDER BY id ASC FOR SHARE` (с фолбэком для упрощённых unit-моков). */
export async function loadLettersPrivacyLocked(
  letterIds: readonly string[],
  letterChat:
    | Pick<
        LetterChatReader,
        | 'textDeniedLetterIds'
        | 'letterPrivacyStates'
        | 'projectIdAndClosed'
        | 'forwardPrivacyStates'
      >
    | undefined,
  tx: TransactionClient,
): Promise<Map<string, EntityPrivacyState>> {
  const unique = [...new Set(letterIds)].sort();
  if (unique.length === 0 || !letterChat) return new Map();
  if (typeof letterChat.forwardPrivacyStates === 'function') {
    return letterChat.forwardPrivacyStates(unique, tx);
  }
  const denied = await letterChat.textDeniedLetterIds(unique, tx);
  const privacyMap = letterChat.letterPrivacyStates
    ? await letterChat.letterPrivacyStates(unique, tx)
    : null;
  const map = new Map<string, EntityPrivacyState>();
  for (const id of unique) {
    if (privacyMap) {
      const st = privacyMap.get(id);
      if (st) {
        map.set(id, {
          projectId: st.projectId,
          confidential: st.confidential || denied.has(id),
          deleted: st.deletedAt !== null,
        });
      }
      continue;
    }
    const st = letterChat.projectIdAndClosed ? await letterChat.projectIdAndClosed(id, tx) : null;
    if (st) {
      map.set(id, {
        projectId: st.projectId,
        confidential: denied.has(id),
        deleted: st.deleted !== false,
      });
    } else if (!denied.has(id)) {
      map.set(id, { projectId: null, confidential: false, deleted: false });
    }
  }
  return map;
}

/**
 * Вставляет блок черновиков пересылки в `tx`, копирует вложения (с опциональной
 * изоляцией `file_id` и обнулением `transcript_*`) и обновляет `vault`/`backlinks` (#2006, I5).
 * При гонке по `Idempotency-Key` на первой записи возвращает `raced` replay.
 */
export async function insertForwardedDrafts(
  deps: {
    writes: Pick<
      MessagesWriteRepository,
      'allocateSeqs' | 'insertMessage' | 'copyAttachments' | 'findExistingByKeys'
    >;
    conversations: Pick<ConversationsRepository, 'listMembers'>;
    vault: Pick<VaultWriteRepository, 'applyForwardCopies'>;
    backlinks?: Pick<BacklinksWriteRepository, 'applyForwardCopies'>;
  },
  ctx: {
    targetConversationId: string;
    userId: string;
    baseKey: string;
    body: ForwardMessagesBody;
    drafts: readonly ForwardMessageDraft[];
    commentMentions: readonly string[];
    threadRootId: string | null;
    isolateAttachments?: boolean;
    targetConfidential?: boolean;
    perMessageFileIdMap?: ReadonlyMap<string, ReadonlyMap<string, string>>;
  },
  tx: TransactionClient,
): Promise<
  | { kind: 'created'; rows: MessageRow[] }
  | { kind: 'raced'; result: { rows: MessageRow[]; members: MemberRow[] } }
> {
  const {
    targetConversationId,
    userId,
    baseKey,
    body,
    drafts,
    commentMentions,
    threadRootId,
    isolateAttachments = false,
    targetConfidential = false,
    perMessageFileIdMap,
  } = ctx;
  const firstSeq = await deps.writes.allocateSeqs(targetConversationId, drafts.length, tx);
  const createdAt = Date.now();
  const created: MessageRow[] = [];
  const vaultCopies: { message: MessageRow; text: string; sourceId?: string }[] = [];

  for (let i = 0; i < drafts.length; i += 1) {
    const draft = drafts[i]!;
    const row = await deps.writes.insertMessage(
      {
        id: randomUUID(),
        conversationId: targetConversationId,
        seq: firstSeq + BigInt(i),
        authorId: userId,
        clientMessageId: draft.sourceId === null ? `${baseKey}:c` : `${baseKey}:${i}`,
        text: draft.text,
        textFormat: draft.textFormat,
        replyToId: null,
        replySnapshot: null,
        urgent: false,
        mentionedUserIds: draft.fwd === null ? [...commentMentions] : [],
        everMentionedUserIds:
          draft.fwd === null && body.comment !== undefined
            ? mentionTokenIds(body.comment, userId)
            : [],
        threadRootId,
        fwd: draft.fwd,
        createdAt: new Date(createdAt + i),
      },
      tx,
    );
    if (!row) {
      const raced =
        created.length === 0
          ? await findForwardReplay(
              { writes: deps.writes, conversations: deps.conversations },
              userId,
              targetConversationId,
              baseKey,
              body,
              tx,
            )
          : null;
      if (!raced) {
        throw DomainException.conflict('Idempotency-Key already used for another forward');
      }
      return { kind: 'raced', result: raced };
    }
    if (draft.sourceId) {
      const msgMap = perMessageFileIdMap?.get(draft.sourceId);
      const copyOpts = buildForwardCopyOpts(isolateAttachments, targetConfidential, msgMap, userId);
      await deps.writes.copyAttachments(draft.sourceId, row.id, tx, copyOpts);
    }
    vaultCopies.push({
      message: row,
      text: draft.text,
      ...(draft.sourceId ? { sourceId: draft.sourceId } : {}),
    });
    created.push(row);
  }

  await deps.vault.applyForwardCopies(tx, targetConversationId, vaultCopies);
  await deps.backlinks?.applyForwardCopies(tx, targetConversationId, vaultCopies, userId);
  return { kind: 'created', rows: created };
}

/** Проверяет право публикации пересылки в целевую беседу (ленту/канал либо валидный тред, #2006, I5). */
export async function assertForwardTargetWritable(
  deps: {
    projectChat: Pick<ProjectChatReader, 'canPost'>;
    messages: Pick<MessagesRepository, 'findByIdInConversation'>;
  },
  ctx: {
    targetConversationId: string;
    conversation: { type: string; projectId: string | null; permissions: unknown };
    membershipRole: string;
    actor: ProjectActor;
    threadRootId: string | null;
  },
  tx: TransactionClient,
): Promise<void> {
  if (ctx.threadRootId !== null) {
    await loadValidatedThreadRoot(deps.messages, ctx.targetConversationId, ctx.threadRootId, tx);
    return;
  }
  const permissions = parsePermissions(ctx.conversation.permissions);
  const allowed =
    ctx.conversation.type === 'project_channel' && ctx.conversation.projectId
      ? await deps.projectChat.canPost(ctx.conversation.projectId, ctx.actor, tx)
      : can(ctx.membershipRole as 'owner' | 'admin' | 'member', permissions, 'post');
  if (!allowed) {
    throw DomainException.forbidden('Posting in this conversation requires permission');
  }
}

/** Собирает опции копирования вложений одного сообщения (строгая изоляция `isolate` + обнуление `transcript_*`, #2006). */
export function buildForwardCopyOpts(
  isolateAttachments: boolean,
  targetConfidential: boolean,
  fileIdMap: ReadonlyMap<string, string> | undefined,
  userId: string,
) {
  if (!isolateAttachments && !targetConfidential) return undefined;
  return {
    ...(isolateAttachments && fileIdMap && fileIdMap.size > 0
      ? { fileIdMap, ownerId: userId }
      : {}),
    ...(isolateAttachments ? { isolate: true } : {}),
    stripTranscript: targetConfidential,
  };
}
