import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  CHAT_SYSTEM_AUTHOR_ID,
  chatMessageBlockSchema,
  type ChatMessage,
  type ChatMessageBlock,
  type MessageAttachment,
  type UserRef,
} from '@nodus/contracts';

import {
  FILE_OBJECT_READER,
  type FileObjectReader,
} from '../../../core/ports/file-object-reader.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { SignedUrlService } from '../../../core/crypto/signed-url.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { MemberRow } from '../conversations/conversations.repository.js';
import type { MessageRow } from './message-row.js';
import { MessagesRepository } from './messages.repository.js';
import { MessagesReactionsRepository } from './messages-reactions.repository.js';
import { authorRefOf, groupBy, groupReactions } from './message-dto.helpers.js';
import { MessagePinsRepository } from './message-pins.repository.js';
import { extractMessageUrls } from './link-extractor.js';
import { LinkPreviewService } from '../link-previews/link-preview.service.js';
import { normalizeUrl } from '../link-previews/url-normalize.js';
import { toAttachmentDto, type AttachmentDtoRow } from './message-attachment.dto.js';
import {
  computeFreshReadAt,
  computeReadAt,
  feedReadCursors,
  isSoloFeedMessage,
  resolveReadByBatch,
  type ReadCursor,
} from './message-read-receipts.js';
import { ThreadReadsRepository } from './thread-reads.repository.js';
import { VoiceListenRepository } from '../voice/voice-listen.repository.js';
import { PollsRepository, buildPollView, collectPollVoterIds } from '../polls/index.js';
import {
  buildForwardedFrom,
  buildReplyPreview,
  fallbackRef,
  type ReplySnapshotValue,
} from './message-reply-preview.js';
import { readMentionedUserIds } from './message-mentioned.js';

/** Накопительное множество упомянутых за историю сообщения (#239). */
export function readEverMentionedUserIds(row: MessageRow): string[] {
  const raw = (row.everMentionedUserIds ?? null) as string[] | null;
  return Array.isArray(raw) ? raw : [];
}

export interface MessageDtoContext {
  viewerId: string;
  /** Участники беседы сообщения (курсоры прочтения для readAt). */
  members: MemberRow[];
  /** Смешанная страница (список бесед: lastMessage разных бесед одним
   *  toDtos, #124): курсоры прочтения берутся ПО СВОЕЙ беседе; нет записи —
   *  fallback на members. */
  membersByConversation?: ReadonlyMap<string, MemberRow[]>;
  /** Тип беседы для расчёта `readBy`: в не-`direct` беседах список прочитавших
   *  виден всем участникам на любом живом несистемном сообщении (#1569). */
  conversationType?: string;
  /** Карта типов бесед для смешанной страницы (`ConversationItemMapper`, #1569). */
  conversationTypesById?: ReadonlyMap<string, string>;
}

/** Курсоры чтения строки: ответ треда — watermark треда (#971), сообщение
 *  ленты — курсор ЛЕНТЫ участников беседы (чтение обсуждения его не двигает). */
function readCursorsFor(
  row: MessageRow,
  ctx: MessageDtoContext,
  threadReaders: ReadonlyMap<string, readonly ReadCursor[]>,
  feedByConversation: Map<string, ReadCursor[]>,
): readonly ReadCursor[] {
  if (row.threadRootId !== null) return threadReaders.get(row.threadRootId) ?? [];
  const cached = feedByConversation.get(row.conversationId);
  if (cached) return cached;
  const cursors = feedReadCursors(membersFor(ctx, row.conversationId));
  feedByConversation.set(row.conversationId, cursors);
  return cursors;
}

/** Курсоры прочтения строки: своя беседа в смешанной странице, иначе members. */
function membersFor(ctx: MessageDtoContext, conversationId: string): MemberRow[] {
  return ctx.membersByConversation?.get(conversationId) ?? ctx.members;
}

/**
 * Сборка ChatMessage DTO из сырых строк: гидратация авторов через read-порт
 * (ADR-0012), readAt по курсорам участников, реакции/вложения/счётчики треда
 * батчами. Надгробие: text='', вложения/реакции/цитата пусты (мок-семантика).
 */
@Injectable()
export class MessageDtoMapper {
  private readonly logger = new Logger(MessageDtoMapper.name);

  constructor(
    private readonly messages: MessagesRepository,
    private readonly reactions: MessagesReactionsRepository,
    private readonly pins: MessagePinsRepository,
    private readonly threadReads: ThreadReadsRepository,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
    private readonly signedUrls: SignedUrlService,
    private readonly linkPreviews: LinkPreviewService,
    @Optional() private readonly voiceListens?: VoiceListenRepository,
    @Optional() private readonly polls?: PollsRepository,
    // #1238: проверка живых файлов вложений, чтобы удалённые администратором
    // рендерились как заглушка `purged: true` без 404.
    @Optional() @Inject(FILE_OBJECT_READER) private readonly fileReader?: FileObjectReader,
  ) {}

  async toDtos(rows: MessageRow[], ctx: MessageDtoContext): Promise<ChatMessage[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const replyIds = [...new Set(rows.flatMap((r) => (r.replyToId ? [r.replyToId] : [])))];
    // Квитанции (#971): ответы тредов — по watermark треда, лента — по курсору беседы.
    const threadRootIds = [
      ...new Set(rows.flatMap((r) => (r.threadRootId ? [r.threadRootId] : []))),
    ];
    const threadReaders = await this.threadReads.readCursorsFor(threadRootIds);
    const feedByConversation = new Map<string, ReadCursor[]>();
    const cursorsFor = (row: MessageRow): readonly ReadCursor[] =>
      readCursorsFor(row, ctx, threadReaders, feedByConversation);
    // Прочитавшие сообщений (#102, #1569): в не-direct беседах видны всем участникам.
    const loadTypes =
      typeof this.messages.findConversationTypesByIds === 'function'
        ? (missingIds: readonly string[]) => this.messages.findConversationTypesByIds(missingIds)
        : undefined;
    const readByRows = await resolveReadByBatch(rows, ctx, cursorsFor, loadTypes);
    const readerIds = new Set(readByRows.flatMap(({ readers }) => readers.map((r) => r.userId)));
    // Реакции и снимки опросов читаются ДО refs: их userId попадают в общий батч (#100, #1359).
    const pollMessageIds = rows.filter((r) => r.kind === 'poll').map((r) => r.id);
    const [reactions, polls] = await Promise.all([
      this.reactions.reactionsFor(ids),
      this.polls && pollMessageIds.length > 0
        ? this.polls.snapshotsForMessages(pollMessageIds)
        : Promise.resolve(new Map()),
    ]);
    const extraUserIds = new Set<string>([
      ...reactions.map((r) => r.userId),
      ...collectPollVoterIds(polls),
    ]);
    const [refs, attachments, threadCounts, pinnedIds, replyOriginals] = await Promise.all([
      this.loadRefs(rows, readerIds, extraUserIds),
      this.messages.attachmentsFor(ids),
      this.messages.threadReplyCounts(rows.filter((r) => r.threadRootId === null).map((r) => r.id)),
      this.pins.pinnedIds(ids),
      replyIds.length > 0 ? this.messages.findByIds(replyIds) : Promise.resolve([]),
    ]);

    const reactionsByMessage = groupBy(reactions, (r) => r.messageId);
    const attachmentsByMessage = groupBy(attachments, (a) => a.messageId);
    // #1238: батч-проверка существования файлов вложений (стикеры пропускаем).
    const checkableFileIds = [
      ...new Set(attachments.filter((a) => a.kind !== 'sticker').map((a) => a.fileId)),
    ];
    const aliveFileIds =
      this.fileReader && checkableFileIds.length > 0
        ? new Set((await this.fileReader.refs(checkableFileIds)).map((r) => r.id))
        : null;
    // Личный статус голосовых (#1172): батч только при чужих голосовых.
    const incomingVoiceMessageIds = rows
      .filter(
        (r) =>
          r.deletedAt === null &&
          r.authorId !== ctx.viewerId &&
          (attachmentsByMessage.get(r.id) ?? []).some((a) => a.kind === 'voice'),
      )
      .map((r) => r.id);
    const listenedVoiceIds =
      incomingVoiceMessageIds.length > 0 && this.voiceListens
        ? await this.voiceListens.listenedMessageIds(ctx.viewerId, incomingVoiceMessageIds)
        : new Set<string>();
    const threadCountByRoot = new Map(threadCounts.map((t) => [t.rootId, t.count]));
    const originalById = new Map(replyOriginals.map((o) => [o.id, o]));

    const firstUrls = rows.map((row) =>
      row.kind === 'poll' || row.kind === 'system'
        ? null
        : (extractMessageUrls(row.text)[0] ?? null),
    );
    const previews = await this.linkPreviews.previewsForUrls(
      firstUrls.filter((url): url is string => url !== null),
    );

    return rows.map((row, index) => {
      const tombstone = row.deletedAt !== null;
      const readers = readByRows[index]?.readers ?? [];
      return {
        id: row.id,
        conversationId: row.conversationId,
        seq: Number(row.seq),
        clientMessageId: row.clientMessageId,
        author: authorRefOf(row.authorId, refs),
        text: tombstone ? '' : row.text,
        textFormat: tombstone ? 'plain' : row.textFormat === 'markdown' ? 'markdown' : 'plain',
        replyToId: row.replyToId,
        reply: tombstone ? null : buildReplyPreview(row, refs, originalById, this.signedUrls),
        threadRootId: row.threadRootId,
        threadRepliesCount: row.threadRootId === null ? (threadCountByRoot.get(row.id) ?? 0) : 0,
        reactions: tombstone
          ? []
          : groupReactions(reactionsByMessage.get(row.id) ?? [], ctx.viewerId, refs),
        attachments: tombstone
          ? []
          : (attachmentsByMessage.get(row.id) ?? []).map((a): MessageAttachment =>
              toAttachmentDto(a, this.signedUrls, {
                listened: row.authorId === ctx.viewerId || listenedVoiceIds.has(row.id),
                purged:
                  aliveFileIds !== null && a.kind !== 'sticker' && !aliveFileIds.has(a.fileId),
              }),
            ),
        editedAt: row.editedAt?.toISOString() ?? null,
        deletedAt: row.deletedAt?.toISOString() ?? null,
        pinned: pinnedIds.has(row.id),
        forwardedFrom: buildForwardedFrom(row, refs),
        readAt: computeReadAt(row, cursorsFor(row), ctx.viewerId, {
          soloConversation: isSoloFeedMessage(row, membersFor(ctx, row.conversationId)),
        }),
        readBy: readers.map(
          (reader): UserRef => refs.get(reader.userId) ?? fallbackRef(reader.userId),
        ),
        urgent: row.urgent,
        mentionedUserIds: tombstone ? [] : readMentionedUserIds(row),
        kind: row.kind as ChatMessage['kind'],
        block: tombstone ? null : this.blockOf(row),
        poll:
          tombstone || row.kind !== 'poll' || !polls.has(row.id)
            ? null
            : buildPollView(
                polls.get(row.id)!,
                ctx.viewerId,
                membersFor(ctx, row.conversationId),
                refs,
              ),
        linkPreview: tombstone
          ? null
          : ((firstUrls[index] ? previews.get(normalizeUrl(firstUrls[index]!) ?? '') : null) ??
            null),
        createdAt: row.createdAt.toISOString(),
      };
    });
  }

  async toDto(row: MessageRow, ctx: MessageDtoContext): Promise<ChatMessage> {
    const [dto] = await this.toDtos([row], ctx);
    if (!dto) throw new Error('toDto: empty page');
    return dto;
  }

  /**
   * DTO ТОЛЬКО ЧТО вставленного сообщения (payload события message_sent,
   * раунд 3 — «буря рефечей»): живые клиенты применяют его в кэш локально по
   * seq. Собирается из данных транзакции отправки БЕЗ лишних запросов:
   * реакции/закрепы/прочитавшие у новой строки невозможны (пусты), вложения
   * переданы уже привязанными (claimAttachments). replyOriginal — строка
   * оригинала цитаты, уже загруженная отправкой (null — оригинал утрачен).
   * Профили читаются по соединению транзакции (tx) — иначе параллельные
   * отправки голодают пул соединений (repro chat-reliability).
   */
  async toFreshDto(
    row: MessageRow,
    ctx: {
      viewerId: string;
      members: MemberRow[];
      replyOriginal: MessageRow | null;
      attachments: AttachmentDtoRow[];
      tx?: TransactionClient;
    },
  ): Promise<ChatMessage> {
    const refs = await this.loadRefs([row], undefined, undefined, ctx.tx);
    const originalById = new Map<string, MessageRow>(
      row.replyToId && ctx.replyOriginal ? [[ctx.replyOriginal.id, ctx.replyOriginal]] : [],
    );
    const pollSnapshot =
      row.kind === 'poll' && this.polls
        ? await this.polls.snapshotForMessage(row.id, ctx.tx)
        : null;
    return {
      id: row.id,
      conversationId: row.conversationId,
      seq: Number(row.seq),
      clientMessageId: row.clientMessageId,
      author: authorRefOf(row.authorId, refs),
      text: row.text,
      textFormat: row.textFormat === 'markdown' ? 'markdown' : 'plain',
      replyToId: row.replyToId,
      reply: buildReplyPreview(row, refs, originalById, this.signedUrls),
      threadRootId: row.threadRootId,
      threadRepliesCount: 0,
      reactions: [],
      // Общий broadcast-DTO события chat.message_sent не привязан к зрителю:
      // отдаём listened: false (клиент нормализует для автора по author.id === meId, #1172).
      attachments: ctx.attachments.map((a) =>
        toAttachmentDto(a, this.signedUrls, {
          listened: false,
        }),
      ),
      editedAt: null,
      deletedAt: null,
      pinned: false,
      forwardedFrom: buildForwardedFrom(row, refs),
      readAt: computeFreshReadAt(row, ctx.members, ctx.viewerId),
      readBy: [],
      urgent: row.urgent,
      mentionedUserIds: readMentionedUserIds(row),
      kind: row.kind as ChatMessage['kind'],
      block: this.blockOf(row),
      poll: pollSnapshot ? buildPollView(pollSnapshot, ctx.viewerId, ctx.members) : null,
      // Свежая отправка: превью ещё нет (конвейер фоновый, #212) — клиент
      // рисует скелетон по наличию URL и патчит по chat.link_preview_ready.
      linkPreview: null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  /** Блок сообщения по виду (#380): payload не разобрался — не роняем ленту,
   *  отдаём обычный пузырь и пишем warn (битый payload виден в логах). */
  private blockOf(row: MessageRow): ChatMessageBlock | null {
    if (row.kind === 'text' || row.payload === null) return null;
    const parsed = chatMessageBlockSchema.safeParse(row.payload);
    if (!parsed.success) {
      this.logger.warn(
        { messageId: row.id, kind: row.kind },
        'chat: payload сообщения не разобрался — блок не отдаём',
      );
      return null;
    }
    return parsed.data;
  }

  private async loadRefs(
    rows: MessageRow[],
    readerIds: Set<string> = new Set(),
    extraIds: Set<string> = new Set(),
    tx?: TransactionClient,
  ): Promise<Map<string, UserRef>> {
    const ids = new Set<string>([...readerIds, ...extraIds]);
    for (const row of rows) {
      if (row.authorId !== CHAT_SYSTEM_AUTHOR_ID) ids.add(row.authorId);
      const snapshot = (row.replySnapshot ?? null) as ReplySnapshotValue | null;
      if (snapshot?.authorId && snapshot.authorId !== CHAT_SYSTEM_AUTHOR_ID) {
        ids.add(snapshot.authorId);
      }
      if (row.fwdAuthorId && row.fwdAuthorId !== CHAT_SYSTEM_AUTHOR_ID) {
        ids.add(row.fwdAuthorId);
      }
    }
    const loaded = await this.userProfiles.findRefs([...ids], tx);
    return new Map(loaded.map((ref) => [ref.id, ref]));
  }
}
