import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  Permission,
  type ConversationListItem,
  type ConversationPermissions,
  type LetterRef,
  type ProjectNodeChatRef,
  type ProjectRef,
  type TaskRef,
  type UserRef,
} from '@nodus/contracts';

import {
  IMMUTABLE_MEDIA_BUCKET_SECONDS,
  SignedUrlService,
} from '../../../core/crypto/signed-url.service.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { parsePermissions } from '../permissions.js';
import {
  LETTER_CHAT_READER,
  type LetterChatReader,
} from '../../correspondence/ports/letter-chat-reader.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import {
  PROJECT_CHAT_READER,
  PROJECT_READER,
  type ProjectChatReader,
  type ProjectReader,
} from '../../projects/ports/project-reader.port.js';
import { MessageDtoMapper } from '../messages/message-dto.mapper.js';
import type { ConversationListRow } from './conversations-list.select.js';
import type { MemberRow } from './conversations.repository.js';

export interface ConversationItemContext {
  viewerId: string;
  /** Права зрителя для проверки видимости секретных проектов (`ProjectReader.refsFor`, #1510). */
  viewerPermissions?: readonly string[];
  /** Участники этой беседы (превью, курсоры для readAt lastMessage). */
  members: MemberRow[];
  /** Профили участников (маппер доберёт недостающее сам). */
  refs?: Map<string, UserRef>;
}

/**
 * Сборка ConversationListItem: membersPreview = участники кроме зрителя
 * («Заметки» — сам зритель; UI использует длину как счётчик группы),
 * lastMessage — полным маппером сообщений, права — из матрицы беседы.
 */
@Injectable()
export class ConversationItemMapper {
  constructor(
    private readonly messageMapper: MessageDtoMapper,
    private readonly signedUrls: SignedUrlService,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
    @Inject(TASK_CHAT_READER) private readonly tasks: TaskChatReader,
    @Inject(LETTER_CHAT_READER) private readonly letters: LetterChatReader,
    @Inject(PROJECT_CHAT_READER) private readonly projects: ProjectChatReader,
    @Optional() @Inject(PROJECT_READER) private readonly projectReader?: ProjectReader,
  ) {}

  async toItem(
    row: ConversationListRow,
    ctx: ConversationItemContext,
  ): Promise<ConversationListItem> {
    const [item] = await this.toItems([row], ctx);
    if (!item) throw new Error('toItem: empty page');
    return item;
  }

  /** Страница списка бесед (#124): lastMessage всех строк — ОДНИМ toDtos
   *  (6 батч-запросов на страницу вместо ~6 на строку; аудит #123: ~300
   *  запросов на GET /chat/conversations). Курсоры прочтения смешанной
   *  страницы — membersByConversation. */
  async toItems(
    rows: ConversationListRow[],
    ctx: ConversationItemContext,
  ): Promise<ConversationListItem[]> {
    const membersByConversation = new Map<string, MemberRow[]>();
    for (const row of rows) {
      membersByConversation.set(
        row.id,
        ctx.members.filter((m) => m.conversationId === row.id),
      );
    }
    // В списке бесед UI использует только `lastMessage.readAt` (галки); полный
    // `readBy` на ~170 участниках раздувал бы каждый ответ `GET /conversations` (#1569).
    const lastDtos = await this.messageMapper.toDtos(
      rows.filter((row) => row.lm_id !== null).map(rowToMessageRow),
      {
        viewerId: ctx.viewerId,
        members: ctx.members,
        membersByConversation,
        skipReadBy: true,
      },
    );
    const dtoById = new Map(lastDtos.map((dto) => [dto.id, dto]));
    // Ссылка на задачу беседы задачи (#252): номер и название — read-порт задач.
    const taskRefs = new Map<string, TaskRef>(
      (await this.tasks.refs(rows.flatMap((row) => (row.task_id ? [row.task_id] : [])))).map(
        (ref) => [ref.id, ref],
      ),
    );
    // Ссылка на проект (#52 Р8, #1510): фильтруем по видимости для зрителя через `ProjectReader.refsFor`,
    // чтобы секретные проекты не утекали в `GET/PATCH /chat/conversations*` у участников писем/задач.
    // При отсутствии `projectReader` (изолированные тесты) — fail-closed для `task`/`letter`.
    const allProjectIds = [
      ...new Set(rows.flatMap((row) => (row.project_id ? [row.project_id] : []))),
    ];
    let projectRefs: Map<string, ProjectRef>;
    if (allProjectIds.length === 0) {
      projectRefs = new Map();
    } else if (this.projectReader?.refsFor) {
      const visible = await this.projectReader.refsFor(
        { id: ctx.viewerId, permissions: ctx.viewerPermissions ?? [] },
        allProjectIds,
      );
      projectRefs = new Map(visible.map((ref) => [ref.id, ref]));
    } else {
      const ownProjectIds = [
        ...new Set(
          rows.flatMap((row) =>
            row.project_id && row.type !== 'task' && row.type !== 'letter' ? [row.project_id] : [],
          ),
        ),
      ];
      projectRefs = new Map(
        (ownProjectIds.length > 0 ? await this.projects.refs(ownProjectIds) : []).map((ref) => [
          ref.id,
          ref,
        ]),
      );
    }
    // Ссылка на письмо беседы письма (#55): номер и тема — read-порт
    // корреспонденции (у незарегистрированного номера нет, тема может пустой).
    const letterRefs = new Map<string, LetterRef>(
      (await this.letters.refs(rows.flatMap((row) => (row.letter_id ? [row.letter_id] : [])))).map(
        (ref) => [ref.id, ref],
      ),
    );
    // Ссылки на папки структуры для `project_node` (#456) — батч без N+1.
    const nodeIds = rows.flatMap((row) => (row.node_id ? [row.node_id] : []));
    const nodeRefs = new Map<string, ProjectNodeChatRef>(
      (nodeIds.length > 0 && this.projects.nodeRefs
        ? await this.projects.nodeRefs(nodeIds)
        : []
      ).map((ref) => [ref.id, ref]),
    );
    // Добираем профили всех участников батчем до цикла (#1686): иначе при вызове
    // `toItem` без `ctx.refs` статусы уволенных не попали бы в фильтр `membersCount`.
    const allRefs = new Map(ctx.refs ?? []);
    const missingMemberIds = [
      ...new Set(ctx.members.map((m) => m.userId).filter((id) => !allRefs.has(id))),
    ];
    if (missingMemberIds.length > 0) {
      for (const ref of await this.userProfiles.findRefs(missingMemberIds)) {
        allRefs.set(ref.id, ref);
      }
    }
    const isCoreAdmin = Boolean(ctx.viewerPermissions?.includes(Permission.CORE_ADMIN));
    const items: ConversationListItem[] = [];
    for (const row of rows) {
      const members = membersByConversation.get(row.id) ?? [];
      const isDirect = row.type === 'direct';
      // В группах/каналах/сущностях считаем и показываем только действующих участников (#1686).
      const activeMembers = isDirect
        ? members
        : members.filter((m) => {
            const ref = allRefs.get(m.userId);
            return ref !== undefined && (ref.status === undefined || ref.status === 'active');
          });
      const deactivatedCount = isDirect
        ? 0
        : members.filter((m) => allRefs.get(m.userId)?.status === 'deactivated').length;
      const canSeeDeactivated =
        !isDirect &&
        !row.readerAccess &&
        (row.role === 'owner' || row.role === 'admin' || isCoreAdmin);
      const preview = await this.membersPreview(row, activeMembers, ctx.viewerId, allRefs);
      const lastMessage = row.lm_id ? (dtoById.get(row.lm_id) ?? null) : null;
      items.push({
        id: row.id,
        type: row.type as ConversationListItem['type'],
        title: row.title,
        // Аватар — файл-дериват (#186): подписная ссылка отдачи files.
        avatarUrl: row.avatar_file_id
          ? this.signedUrls.fileContentUrl(row.avatar_file_id, {
              bucketSeconds: IMMUTABLE_MEDIA_BUCKET_SECONDS,
            })
          : null,
        myRole: row.role as ConversationListItem['myRole'],
        ...(row.readerAccess ? { readOnly: true } : {}),
        ...(row.canJoin ? { canJoin: true } : {}),
        permissions: parsePermissions(row.permissions) as ConversationPermissions,
        draft:
          row.draft_text !== null
            ? {
                text: row.draft_text,
                revision: row.draft_revision ?? 0,
                updatedAt: (row.draft_updated_at ?? new Date()).toISOString(),
              }
            : null,
        visibility: (row.visibility as ConversationListItem['visibility']) ?? null,
        description: row.description,
        ...(row.system_key
          ? { systemKey: row.system_key as ConversationListItem['systemKey'] }
          : {}),
        project:
          row.project_id && (this.projectReader || (row.type !== 'task' && row.type !== 'letter'))
            ? (projectRefs.get(row.project_id) ?? null)
            : null,
        ...(row.node_id ? { node: nodeRefs.get(row.node_id) ?? null } : {}),
        task: row.task_id ? (taskRefs.get(row.task_id) ?? null) : null,
        letter: row.letter_id ? (letterRefs.get(row.letter_id) ?? null) : null,
        membersPreview: preview,
        // Всего активных участников, считая зрителя (#186, #1686); в direct остаётся пара.
        membersCount: activeMembers.length,
        ...(canSeeDeactivated ? { deactivatedMembersCount: deactivatedCount } : {}),
        lastMessage,
        // Активность сортировки (#215): звезда в «Избранном» — как новое
        // сообщение; null — активности не было.
        lastActivityAt: row.last_activity_at?.toISOString() ?? null,
        unreadCount: row.unread_count,
        unread: {
          urgent: row.unread_urgent ?? 0,
          important: row.unread_important ?? 0,
          normal: row.unread_normal ?? 0,
          quiet: row.unread_quiet ?? 0,
        },
        following: row.following ?? true,
        entityClosed: row.entity_closed ?? false,
        // Watermark текущего пользователя: якорь «первое непрочитанное» при
        // открытии беседы (раунд 3) — seq > myLastReadSeq.
        myLastReadSeq: Number(row.my_last_read_seq),
        pinned: row.pinned,
        muted: row.muted,
        snoozed: row.snoozed,
        hidden: row.hidden,
        ...(row.search_match ? { searchMatch: row.search_match } : {}),
      });
    }
    return items;
  }

  private async membersPreview(
    row: ConversationListRow,
    members: MemberRow[],
    viewerId: string,
    preloaded?: Map<string, UserRef>,
  ): Promise<UserRef[]> {
    const otherIds = members.filter((m) => m.userId !== viewerId).map((m) => m.userId);
    // «Заметки» (direct с собой): превью — сам зритель (мок: определяющий признак).
    const ids = otherIds.length === 0 && row.type === 'direct' ? [viewerId] : otherIds;
    if (ids.length === 0) return [];
    const refs = new Map(preloaded ?? []);
    const toLoad = ids.filter((id) => !refs.has(id));
    if (toLoad.length > 0) {
      for (const ref of await this.userProfiles.findRefs(toLoad)) refs.set(ref.id, ref);
    }
    return ids.flatMap((id) => {
      const ref = refs.get(id);
      return ref ? [ref] : [];
    });
  }
}

/** lastMessage из «плоской» строки списка (lm_* колонки) → MessageRow. */
function rowToMessageRow(row: ConversationListRow): Parameters<MessageDtoMapper['toDto']>[0] {
  return {
    id: row.lm_id!,
    conversationId: row.id,
    seq: row.lm_seq!,
    authorId: row.lm_author_id!,
    clientMessageId: row.lm_client_message_id!,
    text: row.lm_text ?? '',
    textFormat: row.lm_text_format ?? undefined,
    kind: row.lm_kind ?? 'text',
    payload: row.lm_payload ?? null,
    urgent: row.lm_urgent ?? false,
    mentionedUserIds: null,
    everMentionedUserIds: null,
    replyToId: row.lm_reply_to_id,
    replySnapshot: row.lm_reply_snapshot ?? null,
    threadRootId: row.lm_thread_root_id,
    fwdConversationId: row.lm_fwd_conversation_id,
    fwdMessageId: row.lm_fwd_message_id,
    fwdAuthorId: row.lm_fwd_author_id,
    fwdThreadRootId: row.lm_fwd_thread_root_id,
    editedAt: row.lm_edited_at,
    editNotifiedAt: row.lm_edit_notified_at ?? null,
    deletedAt: row.lm_deleted_at,
    obliterated: false,
    createdAt: row.lm_created_at!,
    updatedAt: row.lm_created_at!,
  };
}
