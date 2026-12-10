import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import type { ChatUnreadSummary } from '@nodus/contracts';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import {
  ACTIVITY_EXPR,
  buildConversationSearchSql,
  LIST_SELECT,
  LIST_SELECT_AS_READER,
  UNREAD_COUNT_EXPR,
  type ConversationListCursor,
  type ConversationListRow,
} from './conversations-list.select.js';

export interface MemberRow {
  conversationId: string;
  userId: string;
  role: string;
  /** Курсор беседы (непрочитанное): лента + тред. */
  lastReadSeq: bigint;
  lastReadAt: Date | null;
  /** Курсор ленты (квитанции «Просмотрено» сообщений беседы, #971). */
  lastFeedReadSeq: bigint;
  lastFeedReadAt: Date | null;
  joinedAt: Date;
  pinned: boolean;
  muted: boolean;
  snoozed: boolean;
  hidden: boolean;
}

/** Сумма непрочитанных по вкладкам (unread-summary): не пагинирована. */
export type UnreadSummaryRow = ChatUnreadSummary;

interface ListOpts {
  limit: number;
  cursor?: ConversationListCursor;
  searchTitle?: string;
  searchUserIds?: string[];
  /** Id задач/писем, найденных владельцем по названию (#956): у чатов
   *  задач/писем `title` в БД null, поэтому поиск идёт по `task_id`/`letter_id`. */
  searchTaskIds?: string[];
  searchLetterIds?: string[];
  /** Вкладка мессенджера (#252, #456): chats — личные, группы и непроектные каналы,
   *  tasks — задачи, letters — письма; all — без фильтра; direct — только личные. */
  scope?: 'all' | 'chats' | 'tasks' | 'letters' | 'direct';
  includeClosed?: boolean;
}

/**
 * Репозиторий агрегата Conversation — ЧТЕНИЕ: список бесед одним запросом
 * (LATERAL для lastMessage и unread — индекс (conversation_id, seq)
 * обслуживает оба; масштаб 200–300 сотрудников не требует
 * денормализованных счётчиков, watermark last_read_seq каноничен), атрибуты
 * беседы, участие и состав. Запись разнесена по ответственности (I5):
 * беседа — conversations-write.repository, участие — conversation-
 * members.repository, черновики — conversation-drafts.repository.
 */
@Injectable()
export class ConversationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  private client(tx?: TransactionClient): PrismaService | TransactionClient {
    return tx ?? this.prisma;
  }

  /** Страница бесед пользователя (hasMore = limit+1). Скрытые исключены из
   *  списка, но находятся поиском (#1092, модель Telegram «Архив» / Slack):
   *  иначе скрытую группу или канал не вернуть, пока в ней не напишут.
   *  В поиске (#1196) каждая строка получает классификацию `search_match`:
   *  'direct' (личные чаты с найденным сотрудником + совпадения по названию,
   *  задаче или письму) сортируется строго выше 'member' (группы/каналы/проекты,
   *  найденные только по участию сотрудника). */
  async listForUser(userId: string, opts: ListOpts): Promise<ConversationListRow[]> {
    const conditions: Prisma.Sql[] = [Prisma.sql`cm.user_id = ${userId}::uuid`];
    let searchExtraSelect: Prisma.Sql = Prisma.empty;
    let searchRankExpr: Prisma.Sql | null = null;
    if (opts.searchTitle === undefined) conditions.push(Prisma.sql`cm.hidden = false`);
    if (opts.searchTitle !== undefined) {
      const searchSql = buildConversationSearchSql(userId, {
        searchTitle: opts.searchTitle,
        searchUserIds: opts.searchUserIds,
        searchTaskIds: opts.searchTaskIds,
        searchLetterIds: opts.searchLetterIds,
      });
      conditions.push(searchSql.where);
      searchRankExpr = searchSql.rankExpr;
      searchExtraSelect = searchSql.extraSelect;
    }
    if (opts.scope === 'tasks') {
      conditions.push(Prisma.sql`c.type = 'task'`);
    } else if (opts.scope === 'letters') {
      conditions.push(Prisma.sql`c.type = 'letter'`);
    } else if (opts.scope === 'chats') {
      conditions.push(Prisma.sql`c.type NOT IN ('task', 'letter', 'project_chat', 'project_node')`);
    } else if (opts.scope === 'direct') {
      // Точечный поиск собеседника: без фильтра личный чат стоит по
      // активности и на большом аккаунте уходит за первую страницу.
      conditions.push(Prisma.sql`c.type = 'direct'`);
    }
    // Ось сортировки = выдаваемая last_activity_at (#215: «Избранное» живёт
    // и звёздами) — порядок/курсор совпадают с порядком клиента.
    const activity = ACTIVITY_EXPR(userId);
    if (opts.cursor) {
      // Keyset под ORDER BY [rank ASC,] activity DESC NULLS LAST, id DESC: беседы
      // без активности стоят в хвосте и идут ПОСЛЕ любого непустого курсора —
      // NULL-ветка явная (сентинел-сравнение строк их терял, ревью #317).
      const at = opts.cursor.at ?? null;
      const activityCursor =
        at === null
          ? Prisma.sql`(${activity} IS NULL AND c.id < ${opts.cursor.id}::uuid)`
          : Prisma.sql`(
              ${activity} IS NULL
              OR (${activity}, c.id) < (${at}::timestamptz, ${opts.cursor.id}::uuid)
            )`;
      if (searchRankExpr) {
        const rank = opts.cursor.rank ?? 0;
        conditions.push(
          Prisma.sql`(${searchRankExpr} > ${rank} OR (${searchRankExpr} = ${rank} AND ${activityCursor}))`,
        );
      } else {
        conditions.push(activityCursor);
      }
    }
    const where = Prisma.join(conditions, ' AND ');
    const orderBy = searchRankExpr
      ? Prisma.sql`${searchRankExpr} ASC, ${activity} DESC NULLS LAST, c.id DESC`
      : Prisma.sql`${activity} DESC NULLS LAST, c.id DESC`;
    const rows = await this.prisma.$queryRaw<ConversationListRow[]>(Prisma.sql`
      ${LIST_SELECT(userId, searchExtraSelect)}
      WHERE ${where}
      ORDER BY ${orderBy}
      LIMIT ${opts.limit + 1}
    `);
    return rows;
  }

  /**
   * Сводка непрочитанных по вкладкам мессенджера: сумма `unread_count` по
   * ВСЕМ беседам пользователя (список пагинирован — сумма первой страницы
   * врёт). Предикат непрочитанного — общий с LIST_SELECT (UNREAD_COUNT_EXPR),
   * поэтому треды каналов и правленные сообщения считаются одинаково.
   * Скрытые и «посмотреть позже» беседы не входят: счётчик по ним скрыт и в
   * списке (строка сообщает о новом сообщении только после снятия snooze).
   */
  async unreadSummaryForUser(userId: string): Promise<UnreadSummaryRow> {
    // #456 UI-пакет: заглушка — в Пакете 2 заменяется на UNREAD_BUCKETS_LATERAL.
    const rows = await this.prisma.$queryRaw<
      Array<{ chats: number; tasks: number; letters: number; total: number }>
    >(Prisma.sql`
      SELECT
        COALESCE(SUM(u.unread) FILTER (WHERE c.type NOT IN ('task', 'letter', 'project_chat', 'project_node')), 0)::int AS chats,
        COALESCE(SUM(u.unread) FILTER (WHERE c.type = 'task'), 0)::int AS tasks,
        COALESCE(SUM(u.unread) FILTER (WHERE c.type = 'letter'), 0)::int AS letters,
        COALESCE(SUM(u.unread), 0)::int AS total
      FROM conversation_members cm
      JOIN conversations c ON c.id = cm.conversation_id
      CROSS JOIN LATERAL (SELECT ${UNREAD_COUNT_EXPR(userId)} AS unread) u
      WHERE cm.user_id = ${userId}::uuid
        AND cm.hidden = false
        AND cm.snoozed = false
    `);
    const row = rows[0] ?? { chats: 0, tasks: 0, letters: 0, total: 0 };
    const bucket = (normal: number) => ({ urgent: 0, important: 0, normal, quiet: 0 });
    return {
      chats: bucket(row.chats),
      projects: bucket(0),
      tasks: bucket(row.tasks),
      letters: bucket(row.letters),
      total: bucket(row.total),
    };
  }

  /** Одна беседа в форме строки списка (ответ PATCH/создания; null — не член). */
  async findListItem(conversationId: string, userId: string): Promise<ConversationListRow | null> {
    const rows = await this.prisma.$queryRaw<ConversationListRow[]>(Prisma.sql`
      ${LIST_SELECT(userId)}
      WHERE cm.user_id = ${userId}::uuid AND cm.conversation_id = ${conversationId}::uuid
      LIMIT 1
    `);
    return rows[0] ?? null;
  }

  /** Строка беседы для читателя без членства (#433): решающий видит чат
   *  задачи read-only, без непрочитанных, черновика и закрепления. */
  async findListItemAsReader(
    conversationId: string,
    userId: string,
  ): Promise<ConversationListRow | null> {
    const rows = await this.prisma.$queryRaw<ConversationListRow[]>(
      LIST_SELECT_AS_READER(userId, conversationId),
    );
    const row = rows[0];
    // Читатель без членства (#433): интерфейс не показывает отправку —
    // сервер всё равно ответит 404 (членства нет).
    return row ? { ...row, readerAccess: true } : null;
  }

  /** Задача беседы (#433, ADR-0050): проверка «решающего зрителя» и конфиденциальности (поддерживает `tx`). */
  async findTaskId(conversationId: string, tx?: TransactionClient): Promise<string | null> {
    const row = await this.client(tx).conversation.findUnique({
      where: { id: conversationId },
      select: { taskId: true },
    });
    return row?.taskId ?? null;
  }

  /** Письмо беседы `type='letter'` (ADR-0050, #1250): проверка запрета OCR и пересылки (поддерживает `tx`). */
  async findLetterId(conversationId: string, tx?: TransactionClient): Promise<string | null> {
    const row = await this.client(tx).conversation.findUnique({
      where: { id: conversationId },
      select: { type: true, letterId: true },
    });
    return row?.type === 'letter' ? row.letterId : null;
  }

  async findTypeAndPermissions(
    conversationId: string,
    tx?: TransactionClient,
  ): Promise<{
    id: string;
    type: string;
    permissions: Prisma.JsonValue;
    projectId: string | null;
    taskId: string | null;
    letterId: string | null;
  } | null> {
    const client = this.client(tx);
    const rows = await client.$queryRaw<
      {
        id: string;
        type: string;
        permissions: Prisma.JsonValue;
        project_id: string | null;
        task_id: string | null;
        letter_id: string | null;
      }[]
    >(Prisma.sql`
      SELECT id, type, permissions, project_id, task_id, letter_id FROM conversations
      WHERE id = ${conversationId}::uuid LIMIT 1
    `);
    const row = rows[0];
    return row
      ? {
          id: row.id,
          type: row.type,
          permissions: row.permissions,
          projectId: row.project_id,
          taskId: row.task_id,
          letterId: row.letter_id,
        }
      : null;
  }

  /** Признак беседы «Избранное» пользователя (direct с собой: user_min =
   *  user_max = userId, #171) — звезда внутри запрещена и сервером. */
  async isNotesConversation(
    conversationId: string,
    userId: string,
    tx?: TransactionClient,
  ): Promise<boolean> {
    const client = this.client(tx);
    const rows = await client.$queryRaw<{ one: boolean }[]>(Prisma.sql`
      SELECT (type = 'direct' AND user_min = ${userId}::uuid AND user_max = ${userId}::uuid) AS one
      FROM conversations WHERE id = ${conversationId}::uuid LIMIT 1
    `);
    return rows[0]?.one === true;
  }

  /** Последний seq беседы — потолок клампа квитанций просмотров (#102 р.2). */
  async findLastSeq(conversationId: string, tx?: TransactionClient): Promise<bigint | null> {
    const client = this.client(tx);
    const rows = await client.$queryRaw<{ last_seq: bigint }[]>(Prisma.sql`
      SELECT last_seq FROM conversations WHERE id = ${conversationId}::uuid LIMIT 1
    `);
    return rows[0]?.last_seq ?? null;
  }

  /** Остаток непрочитанного одной беседы — ЕДИНЫЙ предикат списка и сводки
   *  (UNREAD_COUNT_EXPR). tx — чтение в транзакции квитанции просмотров, после
   *  её курсоров: число отвечает ровно тому, что квитанция зафиксировала (#1127). */
  async unreadCountFor(
    conversationId: string,
    userId: string,
    tx?: TransactionClient,
  ): Promise<number> {
    const rows = await this.client(tx).$queryRaw<{ unread: number }[]>(Prisma.sql`
      SELECT ${UNREAD_COUNT_EXPR(userId)} AS unread
      FROM conversation_members cm
      JOIN conversations c ON c.id = cm.conversation_id
      WHERE cm.user_id = ${userId}::uuid AND c.id = ${conversationId}::uuid
      LIMIT 1
    `);
    return rows[0]?.unread ?? 0;
  }

  /** Участие пользователя (null — не член/беседы нет: одинаково, чтобы не палить). */
  async findMembership(
    conversationId: string,
    userId: string,
    tx?: TransactionClient,
  ): Promise<MemberRow | null> {
    const client = this.client(tx);
    const rows = await client.$queryRaw<MemberRow[]>(Prisma.sql`
      SELECT conversation_id AS "conversationId", user_id AS "userId", role,
             last_read_seq AS "lastReadSeq", last_read_at as "lastReadAt",
             last_feed_read_seq AS "lastFeedReadSeq", last_feed_read_at as "lastFeedReadAt",
             joined_at as "joinedAt", pinned, muted, snoozed, hidden
      FROM conversation_members
      WHERE conversation_id = ${conversationId}::uuid AND user_id = ${userId}::uuid
      LIMIT 1
    `);
    return rows[0] ?? null;
  }

  /** Число участников беседы (лимит «важного сообщения», #100). */
  async countMembers(conversationId: string, tx?: TransactionClient): Promise<number> {
    const client = this.client(tx);
    const rows = await client.$queryRaw<{ count: bigint }[]>(Prisma.sql`
      SELECT count(*) AS count FROM conversation_members
      WHERE conversation_id = ${conversationId}::uuid
    `);
    return Number(rows[0]?.count ?? 0);
  }

  /** Участники бесед(ы) — membersPreview, курсоры прочтения, роли. */
  async listMembers(conversationIds: string[], tx?: TransactionClient): Promise<MemberRow[]> {
    const client = this.client(tx);
    if (conversationIds.length === 0) return [];
    return client.$queryRaw<MemberRow[]>(Prisma.sql`
      SELECT conversation_id AS "conversationId", user_id AS "userId", role,
             last_read_seq AS "lastReadSeq", last_read_at as "lastReadAt",
             last_feed_read_seq AS "lastFeedReadSeq", last_feed_read_at as "lastFeedReadAt",
             joined_at as "joinedAt", pinned, muted, snoozed, hidden
      FROM conversation_members
      WHERE conversation_id = ANY(${conversationIds}::uuid[])
      ORDER BY joined_at ASC, user_id ASC
    `);
  }

  /** Страница участников (#186): владелец → модераторы → участники, внутри
   *  яруса — по времени входа; keyset-курсор (rank, joined_at, user_id).
   *  searchUserIds — фильтр поиска по имени (сервис резолвит через порт). */
  async listMembersPage(
    conversationId: string,
    opts: {
      limit: number;
      cursor?: { rank: number; joinedAt: string; userId: string };
      searchUserIds?: string[];
    },
    tx?: TransactionClient,
  ): Promise<Array<{ userId: string; role: string; joinedAt: Date }>> {
    const client = this.client(tx);
    const conditions: Prisma.Sql[] = [Prisma.sql`conversation_id = ${conversationId}::uuid`];
    if (opts.searchUserIds !== undefined) {
      conditions.push(Prisma.sql`user_id = ANY(${opts.searchUserIds}::uuid[])`);
    }
    if (opts.cursor) {
      conditions.push(Prisma.sql`(
        CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
        joined_at, user_id
      ) < (
        ${opts.cursor.rank},
        ${opts.cursor.joinedAt}::timestamptz,
        ${opts.cursor.userId}::uuid
      )`);
    }
    return client.$queryRaw<Array<{ userId: string; role: string; joinedAt: Date }>>(Prisma.sql`
      SELECT user_id AS "userId", role, joined_at AS "joinedAt"
      FROM conversation_members
      WHERE ${Prisma.join(conditions, ' AND ')}
      ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, joined_at, user_id
      LIMIT ${opts.limit + 1}
    `);
  }
}
