import { Inject, Injectable, Optional } from '@nestjs/common';
import { z } from 'zod';
import {
  type ConversationVaultPage,
  type ListConversationVaultQuery,
  type UserRef,
  type VaultCounts,
  type VaultItem,
} from '@nodus/contracts';

import {
  FILE_OBJECT_READER,
  type FileObjectReader,
} from '../../../core/ports/file-object-reader.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { decodeCursor, encodeCursor } from '../../../core/pagination/cursor.util.js';
import { SignedUrlService } from '../../../core/crypto/signed-url.service.js';
import {
  LETTER_CHAT_READER,
  type LetterChatReader,
} from '../../correspondence/ports/letter-chat-reader.port.js';
import {
  PROJECT_CHAT_READER,
  type ProjectChatReader,
} from '../../projects/ports/project-reader.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { ConversationsRepository } from '../conversations/conversations.repository.js';
import type { ProjectFeedViewerActor } from '../conversations/project-feed-access.helper.js';
import { toAttachmentDto } from '../messages/message-attachment.dto.js';
import { LinkPreviewService } from '../link-previews/link-preview.service.js';
import { normalizeUrl } from '../link-previews/url-normalize.js';
import { resolveVaultReadAccess } from './vault-read-access.helper.js';
import { VaultRepository } from './vault.repository.js';

/** Курсор витрины: seq сообщения + положение внутри него (sort_order
 *  вложения или position ссылки) — keyset (seq DESC, position ASC). */
const vaultCursorSchema = z.object({
  s: z.number().int().positive(),
  o: z.number().int().min(0).max(2_147_483_647),
});

/**
 * Витрина беседы (#211): серверные списки вложений/ссылок панели «О чате».
 * Доступ выровнен с `MessagesService.list` (I8, #1465): участник беседы,
 * решающий задачи или читатель «Ленты» проекта; остальным 404 без оракула.
 */
@Injectable()
export class VaultService {
  constructor(
    private readonly repo: VaultRepository,
    private readonly conversations: ConversationsRepository,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
    private readonly signedUrls: SignedUrlService,
    private readonly linkPreviews: LinkPreviewService,
    @Optional() @Inject(TASK_CHAT_READER) private readonly taskChat?: TaskChatReader,
    @Optional() @Inject(PROJECT_CHAT_READER) private readonly projectChat?: ProjectChatReader,
    @Optional() @Inject(LETTER_CHAT_READER) private readonly letterChat?: LetterChatReader,
    // #1238: скрываем в витрине «О чате» вложения, перенесённые в корзину/удалённые.
    @Optional() @Inject(FILE_OBJECT_READER) private readonly fileReader?: FileObjectReader,
  ) {}

  /** Страница секции витрины + счётчики всех типов (сводка панели). */
  async list(
    actorOrUserId: string | ProjectFeedViewerActor,
    conversationId: string,
    query: ListConversationVaultQuery,
  ): Promise<ConversationVaultPage> {
    await resolveVaultReadAccess(
      {
        conversations: this.conversations,
        taskChat: this.taskChat,
        projectChat: this.projectChat,
        letterChat: this.letterChat,
      },
      actorOrUserId,
      conversationId,
    );
    const cursor = query.cursor
      ? (() => {
          const decoded = decodeCursor(query.cursor, vaultCursorSchema);
          return { s: BigInt(decoded.s), o: decoded.o };
        })()
      : null;
    const counts = await this.countsInternal(conversationId, query.threadRootId ?? null);

    if (query.type === 'link') {
      const { rows, hasMore } = await this.repo.listLinks(
        conversationId,
        { limit: query.limit, threadRootId: query.threadRootId ?? null },
        cursor,
      );
      const authors = await this.authorRefs(new Set(rows.map((row) => row.authorId)));
      // Обогащение страницы превью (#212, #1675): батч-кэш SWR + ленивый допрогрев.
      const previews = await this.linkPreviews.previewsForUrls(
        rows.map((row) => row.url),
        rows.map((row) => ({
          conversationId: row.conversationId,
          messageId: row.messageId,
          rawUrl: row.url,
          authorId: row.authorId,
        })),
      );
      const items: VaultItem[] = rows.map((row) => ({
        type: 'link' as const,
        messageId: row.messageId,
        conversationId: row.conversationId,
        threadRootId: row.threadRootId,
        author: this.authorRef(authors, row.authorId),
        createdAt: row.messageCreatedAt.toISOString(),
        url: row.url,
        preview: previews.get(normalizeUrl(row.url) ?? '') ?? null,
      }));
      return {
        items,
        nextCursor: hasMore ? encodeCursor(cursorFor(rows[rows.length - 1]!)) : null,
        counts,
      };
    }

    const kind = query.type;
    const { rows, hasMore } = await this.repo.listAttachments(
      conversationId,
      { kind, limit: query.limit, threadRootId: query.threadRootId ?? null },
      cursor,
    );
    const aliveIds =
      this.fileReader && rows.length > 0
        ? new Set((await this.fileReader.refs(rows.map((r) => r.fileId))).map((ref) => ref.id))
        : null;
    const visibleRows = aliveIds ? rows.filter((row) => aliveIds.has(row.fileId)) : rows;
    const authors = await this.authorRefs(new Set(visibleRows.map((row) => row.authorId)));
    const items: VaultItem[] = visibleRows.map((row) => ({
      type: kind,
      messageId: row.messageId,
      conversationId,
      threadRootId: row.threadRootId,
      author: this.authorRef(authors, row.authorId),
      createdAt: row.messageCreatedAt.toISOString(),
      attachment: toAttachmentDto(row, this.signedUrls),
    }));
    return {
      items,
      nextCursor: hasMore ? encodeCursor(cursorFor(rows[rows.length - 1]!)) : null,
      counts,
    };
  }

  /** Счётчики категорий витрины (панель-профиль, реф Telegram): без скоупа —
   *  O(1) из stats, с тредом — на лету. */
  async counts(
    actorOrUserId: string | ProjectFeedViewerActor,
    conversationId: string,
    threadRootId: string | null,
  ): Promise<VaultCounts> {
    await resolveVaultReadAccess(
      {
        conversations: this.conversations,
        taskChat: this.taskChat,
        projectChat: this.projectChat,
        letterChat: this.letterChat,
      },
      actorOrUserId,
      conversationId,
    );
    return this.countsInternal(conversationId, threadRootId);
  }

  private countsInternal(
    conversationId: string,
    threadRootId: string | null,
  ): Promise<VaultCounts> {
    return threadRootId
      ? this.repo.threadCounts(conversationId, threadRootId)
      : this.repo.conversationCounts(conversationId);
  }

  /** Гидратация авторов через read-порт (ADR-0012, как в ленте сообщений). */
  private async authorRefs(ids: Set<string>): Promise<Map<string, UserRef>> {
    const map = new Map<string, UserRef>();
    if (ids.size === 0) return map;
    for (const ref of await this.userProfiles.findRefs([...ids])) map.set(ref.id, ref);
    return map;
  }

  /** Fallback профиля (паттерн message-dto.mapper): пользователя нет в
   *  справочнике — строка витрины всё равно собирается, без 500. */
  private authorRef(authors: Map<string, UserRef>, id: string): UserRef {
    return authors.get(id) ?? { id, displayName: 'Пользователь', avatarUrl: null };
  }
}

/** Курсор последней строки страницы: seq сообщения + sort_order вложения
 *  (или position ссылки). */
function cursorFor(last: { seq: bigint; sortOrder?: number; position?: number }): {
  s: number;
  o: number;
} {
  return { s: Number(last.seq), o: last.sortOrder ?? last.position ?? 0 };
}
