import { randomUUID } from 'node:crypto';
import type { ForwardMessagesBody } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { BacklinksWriteRepository } from '../backlinks/backlinks-write.repository.js';
import type {
  ConversationsRepository,
  MemberRow,
} from '../conversations/conversations.repository.js';
import type { VaultWriteRepository } from '../vault/vault-write.repository.js';
import { mentionTokenIds } from './mentions.js';
import { findForwardReplay } from './message-forward-replay.helper.js';
import type { MessageRow } from './message-row.js';
import type { ForwardMessageDraft } from './messages-send-prepare.js';
import type { MessagesWriteRepository } from './messages-write.repository.js';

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
    copyOpts?: {
      fileIdMap?: ReadonlyMap<string, string>;
      ownerId?: string;
      stripTranscript?: boolean;
    };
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
    copyOpts,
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

/** Собирает опции копирования вложений пересылки (изоляция `file_id` + обнуление `transcript_*`, #2006). */
export function buildForwardCopyOpts(
  isolateAttachments: boolean,
  targetConfidential: boolean,
  clonedFileIds: ReadonlyMap<string, string>,
  userId: string,
) {
  if (!isolateAttachments && !targetConfidential) return undefined;
  return {
    ...(isolateAttachments && clonedFileIds.size > 0
      ? { fileIdMap: clonedFileIds, ownerId: userId }
      : {}),
    stripTranscript: targetConfidential,
  };
}
