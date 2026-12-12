import { Inject, Injectable, Optional } from '@nestjs/common';
import { z } from 'zod';
import {
  type ConversationGalleryPage,
  type GalleryMediaItem,
  type ListConversationGalleryQuery,
  type UserRef,
} from '@nodus/contracts';

import { SignedUrlService } from '../../../core/crypto/signed-url.service.js';
import { decodeCursor, encodeCursor } from '../../../core/pagination/cursor.util.js';
import {
  FILE_OBJECT_READER,
  type FileObjectReader,
} from '../../../core/ports/file-object-reader.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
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
import { VaultGalleryRepository, type GalleryAttachmentRow } from './vault-gallery.repository.js';
import { resolveVaultReadAccess } from './vault-read-access.helper.js';

/** Верхняя граница PostgreSQL int4 (для защиты `::int` от переполнения P2010). */
const MAX_INT4 = 2_147_483_647;

/** Курсор сквозной медиа-галереи: порядковый номер сообщения и sort_order вложения. */
const galleryCursorSchema = z.object({
  s: z.number().int().positive(),
  o: z.number().int().min(0).max(MAX_INT4),
});

/**
 * Сервис сквозной медиа-галереи беседы (#1465): двунаправленное окно фото+видео
 * вокруг якорного вложения (`aroundAttachmentId`) и подгрузка в обе стороны
 * (`older` / `newer`) в строгом хронологическом порядке (старее → новее).
 */
@Injectable()
export class VaultGalleryService {
  constructor(
    private readonly repo: VaultGalleryRepository,
    private readonly conversations: ConversationsRepository,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
    private readonly signedUrls: SignedUrlService,
    @Optional() @Inject(TASK_CHAT_READER) private readonly taskChat?: TaskChatReader,
    @Optional() @Inject(PROJECT_CHAT_READER) private readonly projectChat?: ProjectChatReader,
    @Optional() @Inject(LETTER_CHAT_READER) private readonly letterChat?: LetterChatReader,
    // #1238: скрываем в сквозной медиа-галерее вложения, перенесённые в корзину/удалённые.
    @Optional() @Inject(FILE_OBJECT_READER) private readonly fileReader?: FileObjectReader,
  ) {}

  /** Возвращает окно сквозной галереи вокруг вложения или страницу от курсора. */
  async list(
    actorOrUserId: string | ProjectFeedViewerActor,
    conversationId: string,
    query: ListConversationGalleryQuery,
  ): Promise<ConversationGalleryPage> {
    const { canForward } = await resolveVaultReadAccess(
      {
        conversations: this.conversations,
        taskChat: this.taskChat,
        projectChat: this.projectChat,
        letterChat: this.letterChat,
      },
      actorOrUserId,
      conversationId,
    );

    const scopeOpts = {
      kind: query.kind,
      scope: query.scope,
      threadRootId: query.scope === 'thread' ? (query.threadRootId ?? null) : null,
    };

    if (query.aroundAttachmentId) {
      const anchor = await this.repo.findAnchor(
        conversationId,
        query.aroundAttachmentId,
        scopeOpts,
      );
      if (!anchor) {
        return {
          items: [],
          hasOlder: false,
          hasNewer: false,
          olderCursor: null,
          newerCursor: null,
          canForward,
        };
      }
      const anchorCursor = { s: anchor.seq, o: anchor.sortOrder };
      const [older, newer] = await Promise.all([
        this.repo.listSlice(
          conversationId,
          { ...scopeOpts, limit: query.limit },
          anchorCursor,
          'older',
        ),
        this.repo.listSlice(
          conversationId,
          { ...scopeOpts, limit: query.limit },
          anchorCursor,
          'newer',
        ),
      ]);
      const combined = [...older.rows, anchor, ...newer.rows];
      return this.buildPage(conversationId, combined, older.hasMore, newer.hasMore, canForward);
    }

    const cursor = query.cursor
      ? (() => {
          const decoded = decodeCursor(query.cursor, galleryCursorSchema);
          return { s: BigInt(decoded.s), o: decoded.o };
        })()
      : null;
    const direction = query.direction ?? 'older';
    const { rows, hasMore } = await this.repo.listSlice(
      conversationId,
      { ...scopeOpts, limit: query.limit },
      cursor,
      direction,
    );
    const hasOlder = direction === 'older' ? hasMore : cursor !== null;
    const hasNewer = direction === 'newer' ? hasMore : cursor !== null;
    return this.buildPage(conversationId, rows, hasOlder, hasNewer, canForward);
  }

  /** Сборка DTO страницы галереи с гидратацией профилей авторов и курсорами краёв. */
  private async buildPage(
    conversationId: string,
    rows: GalleryAttachmentRow[],
    hasOlder: boolean,
    hasNewer: boolean,
    canForward: boolean,
  ): Promise<ConversationGalleryPage> {
    const aliveIds =
      this.fileReader && rows.length > 0
        ? new Set((await this.fileReader.refs(rows.map((r) => r.fileId))).map((ref) => ref.id))
        : null;
    const visibleRows = aliveIds ? rows.filter((row) => aliveIds.has(row.fileId)) : rows;
    const authors = await this.authorRefs(new Set(visibleRows.map((row) => row.authorId)));
    const items: GalleryMediaItem[] = visibleRows.map((row) => ({
      id: row.id,
      mediaKind: row.kind === 'image' ? 'image' : 'video',
      messageId: row.messageId,
      conversationId,
      threadRootId: row.threadRootId,
      seq: Number(row.seq),
      sortOrder: row.sortOrder,
      author: authors.get(row.authorId) ?? {
        id: row.authorId,
        displayName: 'Пользователь',
        avatarUrl: null,
      },
      createdAt: row.messageCreatedAt.toISOString(),
      caption: row.caption,
      textFormat: row.textFormat === 'markdown' ? 'markdown' : 'plain',
      attachment: toAttachmentDto(row, this.signedUrls),
    }));
    const first = rows[0];
    const last = rows[rows.length - 1];
    return {
      items,
      hasOlder,
      hasNewer,
      olderCursor:
        hasOlder && first ? encodeCursor({ s: Number(first.seq), o: first.sortOrder }) : null,
      newerCursor:
        hasNewer && last ? encodeCursor({ s: Number(last.seq), o: last.sortOrder }) : null,
      canForward,
    };
  }

  /** Гидратация профилей авторов через read-порт (ADR-0012). */
  private async authorRefs(ids: Set<string>): Promise<Map<string, UserRef>> {
    const map = new Map<string, UserRef>();
    if (ids.size === 0) return map;
    for (const ref of await this.userProfiles.findRefs([...ids])) map.set(ref.id, ref);
    return map;
  }
}
