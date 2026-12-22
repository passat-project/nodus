import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { totalUnreadBuckets, type ChatUnreadSummary, type UnreadBuckets } from '@nodus/contracts';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import {
  ACTIVITY_EXPR,
  buildConversationSearchSql,
  buildExcludeDirectDeactivatedSql,
  LIST_SELECT,
  LIST_SELECT_AS_READER,
  LIST_VISIBILITY_CONDITION,
  type ConversationListCursor,
  type ConversationListRow,
} from './conversations-list.select.js';
import { queryUnreadBucketsFor, queryUnreadSummaryForUser } from './conversations-unread.helper.js';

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
  following?: boolean;
}

/** Сумма непрочитанных по вкладкам (unread-summary): не пагинирована. */
export type UnreadSummaryRow = ChatUnreadSummary;

interface ListOpts {
  limit: number;
  cursor?: ConversationListCursor;
  searchTitle?: string;
  searchUserIds?: string[];
  /** Все сотрудники (вкл. уволенных) для поиска существующих `direct`-чатов (#1686). */
  searchDirectUserIds?: string[];
  /** Уволенные сотрудники — исключение старых `direct` из обычного списка (#1686). */
  deactivatedUserIds?: string[];
  /** Id задач/писем, найденных владельцем по названию (#956): у чатов
   *  задач/писем `title` в БД null, поэтому поиск идёт по `task_id`/`letter_id`. */
  searchTaskIds?: string[];
  searchLetterIds?: string[];
  /** Вкладка мессенджера (#252, #456): chats — личные, группы и непроектные каналы,
   *  tasks — задачи, letters — письма; all — без фильтра; direct — только личные. */
  scope?: 'all' | 'chats' | 'tasks' | 'letters' | 'direct';
  includeClosed?: boolean;
  /** Показать только беседы с непрочитанными сообщениями (1-клик фильтр, #1510). */
  unreadOnly?: boolean;
  /** Исключить конфиденциальные беседы (облачный ИИ-ассистент, ADR-0044/0050). */
  excludeConfidential?: {
    projectIds: readonly string[];
    /** Если `true` — исключать любые беседы с `project_id IS NOT NULL` (fail-closed без порта проектов). */
    excludeAllProjectConversations?: boolean;
  };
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
    if (opts.searchTitle === undefined) {
      conditions.push(LIST_VISIBILITY_CONDITION);
      const excludeDeactivatedDirect = buildExcludeDirectDeactivatedSql(
        userId,
        opts.deactivatedUserIds ?? [],
      );
      if (excludeDeactivatedDirect) conditions.push(excludeDeactivatedDirect);
    }
    if (opts.searchTitle !== undefined) {
      const searchSql = buildConversationSearchSql(userId, {
        searchTitle: opts.searchTitle,
        searchUserIds: opts.searchUserIds,
        searchDirectUserIds: opts.searchDirectUserIds,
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
      // F3 (#456): каналы проектов живут во вкладке «Проекты», ручные каналы — в «Чатах».
      conditions.push(
        Prisma.sql`(c.type IN ('direct', 'group') OR (c.type = 'project_channel' AND c.project_id IS NULL))`,
      );
    } else if (opts.scope === 'direct') {
      conditions.push(Prisma.sql`c.type = 'direct'`);
    }
    // Автоскрытие завершённых задач/писем при отсутствии действенных непрочитанных
    // (#456, #1511: тихие переходы статусов `unread_quiet` не должны удерживать закрытую задачу).
    if (
      (opts.scope === 'tasks' || opts.scope === 'letters') &&
      !opts.includeClosed &&
      opts.searchTitle === undefined
    ) {
      conditions.push(
        Prisma.sql`(c.entity_closed = false OR (ub.unread_urgent + ub.unread_important + ub.unread_normal) > 0)`,
      );
    }
    if (opts.unreadOnly) {
      conditions.push(
        Prisma.sql`NOT cm.snoozed AND (ub.unread_urgent + ub.unread_important + ub.unread_normal + ub.unread_quiet) > 0`,
      );
    }
    if (opts.excludeConfidential) {
      const ex = opts.excludeConfidential;
      // Fail-closed исключение бесед с нарушенной ссылкой на сущность.
      conditions.push(Prisma.sql`NOT (c.type = 'letter' AND c.letter_id IS NULL)`);
      conditions.push(Prisma.sql`NOT (c.type = 'task' AND c.task_id IS NULL)`);
      conditions.push(
        Prisma.sql`NOT (c.type IN ('project_chat', 'project_node') AND c.project_id IS NULL)`,
      );
      if (ex.excludeAllProjectConversations) {
        conditions.push(Prisma.sql`c.project_id IS NULL`);
      } else if (ex.projectIds.length > 0) {
        conditions.push(
          Prisma.sql`(c.project_id IS NULL OR c.project_id <> ALL(${[...ex.projectIds]}::uuid[]))`,
        );
      }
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

  /** Сводка непрочитанных по 4 вкладкам и дедуплицированный `total` рейки (#456, В1/Р4, #1686). */
  unreadSummaryForUser(
    userId: string,
    deactivatedUserIds?: readonly string[],
  ): Promise<UnreadSummaryRow> {
    return queryUnreadSummaryForUser(this.prisma, userId, deactivatedUserIds);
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
    systemKey: string | null;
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
        system_key: string | null;
        permissions: Prisma.JsonValue;
        project_id: string | null;
        task_id: string | null;
        letter_id: string | null;
      }[]
    >(Prisma.sql`
      SELECT id, type, system_key, permissions, project_id, task_id, letter_id FROM conversations
      WHERE id = ${conversationId}::uuid LIMIT 1
    `);
    const row = rows[0];
    return row
      ? {
          id: row.id,
          type: row.type,
          systemKey: row.system_key,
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

  /** Остаток непрочитанного одной беседы по 4 бакетам (`UNREAD_BUCKETS_LATERAL`, #456). */
  unreadBucketsFor(
    conversationId: string,
    userId: string,
    tx?: TransactionClient,
  ): Promise<UnreadBuckets> {
    return queryUnreadBucketsFor(this.client(tx), conversationId, userId);
  }

  /** Суммарный остаток непрочитанного одной беседы — через `unreadBucketsFor`. */
  async unreadCountFor(
    conversationId: string,
    userId: string,
    tx?: TransactionClient,
  ): Promise<number> {
    return totalUnreadBuckets(await this.unreadBucketsFor(conversationId, userId, tx));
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
             joined_at as "joinedAt", pinned, muted, snoozed, hidden, following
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
      /** Явный белый список участников (напр., секция «Уволенные», #1686). */
      includeUserIds?: string[];
      /** Исключённые участники (скрытые уволенные в основном списке, #1686). */
      excludeUserIds?: string[];
    },
    tx?: TransactionClient,
  ): Promise<Array<{ userId: string; role: string; joinedAt: Date; joinedAtCursor?: string }>> {
    const client = this.client(tx);
    const conditions: Prisma.Sql[] = [Prisma.sql`conversation_id = ${conversationId}::uuid`];
    if (opts.searchUserIds !== undefined) {
      conditions.push(Prisma.sql`user_id = ANY(${opts.searchUserIds}::uuid[])`);
    }
    if (opts.includeUserIds !== undefined) {
      conditions.push(Prisma.sql`user_id = ANY(${opts.includeUserIds}::uuid[])`);
    }
    if (opts.excludeUserIds !== undefined && opts.excludeUserIds.length > 0) {
      conditions.push(Prisma.sql`user_id <> ALL(${opts.excludeUserIds}::uuid[])`);
    }
    if (opts.cursor) {
      // Курсор обязан совпадать с направлением ORDER BY ... ASC (`>`), иначе
      // вторая страница возвращает предыдущие строки. Поле `joinedAtCursor` приходит
      // из PostgreSQL с микросекундами (`to_char(..., 'US')`), поэтому не теряет
      // точность в `Date.toISOString()` и не зависит от состояния граничной строки (#1753).
      conditions.push(Prisma.sql`(
        CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
        joined_at, user_id
      ) > (
        ${opts.cursor.rank},
        ${opts.cursor.joinedAt}::timestamptz,
        ${opts.cursor.userId}::uuid
      )`);
    }
    return client.$queryRaw<
      Array<{ userId: string; role: string; joinedAt: Date; joinedAtCursor: string }>
    >(Prisma.sql`
      SELECT user_id AS "userId",
             role,
             joined_at AS "joinedAt",
             to_char(joined_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "joinedAtCursor"
      FROM conversation_members
      WHERE ${Prisma.join(conditions, ' AND ')}
      ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, joined_at, user_id
      LIMIT ${opts.limit + 1}
    `);
  }
}
