import { Prisma } from '../../../generated/prisma/client.js';

/**
 * SQL-селект списка бесед одним запросом (LATERAL для lastMessage и 4 бакетов
 * непрочитанного — индекс `(conversation_id, seq)` обслуживает оба; масштаб
 * 200–300 сотрудников не требует денормализованных счётчиков, watermark
 * `last_read_seq` каноничен). Вынесен из `ConversationsRepository` (#243, #456).
 */

/** Строка списка бесед (сырой SQL): беседа + участие + черновик + lastMessage + 4 бакета unread. */
export interface ConversationListRow {
  id: string;
  type: string;
  system_key?: string | null;
  title: string | null;
  description: string | null;
  visibility: string | null;
  permissions: Prisma.JsonValue;
  avatar_file_id: string | null;
  task_id: string | null;
  letter_id: string | null;
  project_id: string | null;
  node_id: string | null;
  entity_closed: boolean;
  last_message_at: Date | null;
  last_activity_at: Date | null;
  role: string;
  pinned: boolean;
  muted: boolean;
  muted_until?: Date | null;
  mute_mode?: string | null;
  snoozed: boolean;
  hidden: boolean;
  following: boolean;
  draft_text: string | null;
  draft_revision: number | null;
  draft_updated_at: Date | null;
  unread_count: number;
  unread_urgent: number;
  unread_important: number;
  unread_normal: number;
  unread_quiet: number;
  unread_mentions?: number;
  unread_reactions_count?: number;
  my_last_read_seq: bigint;
  lm_id: string | null;
  lm_seq: bigint | null;
  lm_author_id: string | null;
  lm_client_message_id: string | null;
  lm_text: string | null;
  lm_text_format?: string | null;
  lm_kind?: string | null;
  lm_payload?: Prisma.JsonValue | null;
  lm_urgent: boolean | null;
  lm_reply_to_id: string | null;
  lm_reply_snapshot: Prisma.JsonValue | null;
  lm_thread_root_id: string | null;
  lm_fwd_conversation_id: string | null;
  lm_fwd_message_id: string | null;
  lm_fwd_author_id: string | null;
  lm_fwd_thread_root_id: string | null;
  lm_edited_at: Date | null;
  lm_edit_notified_at?: Date | null;
  lm_deleted_at: Date | null;
  lm_created_at: Date | null;
  /** Строка читателя без членства (#433, #456): интерфейс показывает readOnly. */
  readerAccess?: boolean;
  /** Может ли читатель присоединиться к обсуждению (`POST /join`, #456). */
  canJoin?: boolean;
  search_match?: 'direct' | 'member' | null;
}

/**
 * Условие видимости беседы в обычном списке (#1595): пустой личный чат (без
 * живого несистемного сообщения и активного черновика) не показываем — его
 * создаёт простое открытие профиля. Исключения: «Избранное» (с собой),
 * системные беседы компании, группы/каналы/задачи/письма. В поиске не
 * применяется (люди находятся по имени собеседника).
 */
export const LIST_VISIBILITY_CONDITION = Prisma.sql`cm.hidden = false AND (
  c.type <> 'direct'
  OR c.user_min = c.user_max
  OR c.system_key IN ('company_general', 'company_news')
  OR d.conversation_id IS NOT NULL
  OR EXISTS (
    SELECT 1 FROM messages vm
    WHERE vm.conversation_id = c.id
      AND vm.kind <> 'system'
      AND vm.deleted_at IS NULL
      AND NOT vm.obliterated
  )
)`;

/** Курсор списка бесед: keyset по `(last_activity_at NULLS LAST, id)`. */
export interface ConversationListCursor {
  at: string | null;
  id: string;
  rank?: number;
}

/** Активность беседы (#215, #1955) — единое выражение для выдачи, ORDER BY и keyset-курсора:
 *  - «Избранное»: GREATEST(last_message_at, последняя закладка);
 *  - каналы (`project_channel`): GREATEST(last_message_at, `wt.created_at` — последний живой
 *    несистемный ответ в наблюдаемых тредах, вычисляемый один раз в `WATCHED_THREAD_LAST_LATERAL`);
 *  - остальные беседы: `c.last_message_at`. */
export const ACTIVITY_EXPR = (userId: string): Prisma.Sql => Prisma.sql`
  CASE
    WHEN c.type = 'direct' AND c.user_min = c.user_max AND c.user_min = ${userId}::uuid
      THEN GREATEST(
        c.last_message_at,
        (SELECT max(f.created_at) FROM favorites f WHERE f.user_id = ${userId}::uuid)
      )
    WHEN c.type = 'project_channel'
      THEN GREATEST(c.last_message_at, wt.created_at)
    ELSE c.last_message_at
  END`;

/** Эффективный признак выключенных уведомлений беседы: постоянный `muted` или активный `muted_until` (#2021). */
export const EFFECTIVE_MUTED_SQL = Prisma.sql`(cm.muted = true OR (cm.muted_until IS NOT NULL AND cm.muted_until > now()))`;

/** Условие прямого обращения (`@упоминание`, `@all` или прямой `reply` на моё сообщение в не-`direct` беседе):
 *  пробивает беззвучный режим чата (`muted` / `muted_until`), #2021.
 *  В личных чатах (`c.type = 'direct'`) цитата не пробивает mute (согласованно с `priority-resolver.ts`). */
export const MENTION_OR_REPLY_PREDICATE = (userId: string): Prisma.Sql => Prisma.sql`(
  (um.mentioned_user_ids IS NOT NULL AND (
    um.mentioned_user_ids @> to_jsonb(${userId}::text)
    OR um.mentioned_user_ids @> to_jsonb('all'::text)
  ))
  OR (c.type <> 'direct' AND um.reply_to_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM messages rm
    WHERE rm.id = um.reply_to_id
      AND rm.conversation_id = c.id
      AND rm.author_id = ${userId}::uuid
  ))
)`;

/** Условие «важное сообщение (`high`)» внутри `UNREAD_BUCKETS_LATERAL` (#456, Р4, #1677, #2021):
 *  - `@упоминания` / `@all` и прямые `reply` на сообщения пользователя — пробивают `muted`;
 *  - обычные сообщения в личном чате (`direct`) — важны, если беседа не заглушена.
 *  Обычные ответы в наблюдаемых тредах без упоминания/реплая считаются `normal`. */
const IMPORTANT_FOR_USER_SQL = (userId: string): Prisma.Sql => Prisma.sql`(
  ${MENTION_OR_REPLY_PREDICATE(userId)}
  OR (c.type = 'direct' AND NOT ${EFFECTIVE_MUTED_SQL})
)`;

/**
 * Условие включения `unread_quiet` в агрегированные счётчики (рейка, вкладки, проекты,
 * сводки вкладок «Задачи»/«Письма»): у закрытых задач и писем (`entity_closed = true`)
 * тихие непрочитанные (например, переходы статусов) скрыты из основных списков (#1511),
 * поэтому не должны зажигать фантомную серую точку, которую нельзя найти и прочитать.
 */
export const NOT_CLOSED_ENTITY_QUIET_SQL = Prisma.sql`NOT (c.type IN ('task', 'letter') AND c.entity_closed = true)`;

/**
 * Единый `LATERAL` для 4 бакетов непрочитанных (#456, Р4, #2021) одним range-сканом
 * `(conversation_id, seq)`:
 * - `unread_urgent`: срочные с молнией (`um.urgent = true`, пробивают Mute и `following=false`);
 * - `unread_important`: `@упоминания` и прямые ответы на мои сообщения (пробивают Mute!), плюс незаглушённая личка;
 * - `unread_normal`: обычные `text`/`poll` (и ответы в наблюдаемых тредах без упоминания/реплая) в незаглушённых беседах с `following = true`;
 * - `unread_quiet`: заглушённые (кроме `urgent` и `@упоминаний`/reply) и системные блоки переходов (`following = true`).
 * Отметка «Посмотреть позже» (`cm.snoozed`) счётчики не подавляет (#1960).
 *
 * Изоляция ленты и тредов (#2021): корневые сообщения (`thread_root_id IS NULL`) всегда
 * проверяются по `cm.last_feed_read_seq/at`, а ответы в тредах (`thread_root_id IS NOT NULL`) —
 * по `thread_participants.last_read_seq` (в т.ч. в `group`-чатах, чтобы чтение треда не обнуляло
 * ленту и не оставляло «залипших» уведомлений в колокольчике).
 */
export const UNREAD_BUCKETS_LATERAL = (userId: string): Prisma.Sql => {
  const imp = IMPORTANT_FOR_USER_SQL(userId);
  // Три индексируемые взаимоисключающие ветки с short-circuit (#2021):
  // 1) новые корни ленты (`c.last_seq > cm.last_feed_read_seq` + индекс `(conversation_id, seq)`);
  // 2) осознанные правки прочитанных корней (`c.last_edit_notified_at > cm.last_feed_read_at`, `is_edit_only = true`);
  // 3) непрочитанные ответы в наблюдаемых тредах (partial-индекс `(conversation_id, thread_root_id, seq)`).
  // `cm.user_id IS NOT NULL` позволяет безопасно использовать LATERAL и после `LEFT JOIN conversation_members cm`.
  return Prisma.sql`
    LEFT JOIN LATERAL (
      SELECT
        CASE WHEN cm.user_id IS NULL THEN 0 ELSE COUNT(*) FILTER (
          WHERE um.urgent = true AND NOT um.is_edit_only
        )::int END AS unread_urgent,
        CASE WHEN cm.user_id IS NULL THEN 0 ELSE COUNT(*) FILTER (
          WHERE NOT um.urgent AND NOT um.is_edit_only AND um.kind <> 'system' AND ${imp}
        )::int END AS unread_important,
        CASE WHEN cm.user_id IS NULL THEN 0 ELSE COUNT(*) FILTER (
          WHERE NOT ${EFFECTIVE_MUTED_SQL} AND cm.following = true
            AND (
              (um.is_edit_only AND um.kind <> 'system')
              OR (NOT um.is_edit_only AND NOT um.urgent AND um.kind IN ('text', 'poll') AND NOT ${imp})
            )
        )::int END AS unread_normal,
        CASE WHEN cm.user_id IS NULL THEN 0 ELSE COUNT(*) FILTER (
          WHERE NOT um.is_edit_only AND um.kind <> 'system'
            AND ${MENTION_OR_REPLY_PREDICATE(userId)}
            AND um.seq > GREATEST(COALESCE(cm.mentions_read_seq, 0), um.tp_mentions_read_seq)
        )::int END AS unread_mentions,
        CASE WHEN cm.user_id IS NULL THEN 0 ELSE COUNT(*) FILTER (
          WHERE cm.following = true
            AND (
              (um.is_edit_only AND um.kind <> 'system' AND ${EFFECTIVE_MUTED_SQL})
              OR (
                NOT um.is_edit_only AND NOT um.urgent
                AND (
                  (um.kind = 'system' AND um.payload->>'event' = 'company_member_joined')
                  OR (um.kind <> 'system'
                      AND (${EFFECTIVE_MUTED_SQL} OR um.kind NOT IN ('text', 'poll'))
                      AND NOT ${imp})
                )
              )
            )
        )::int END AS unread_quiet
      FROM (
        SELECT um.seq, um.urgent, um.kind, um.payload, um.mentioned_user_ids, um.reply_to_id, false AS is_edit_only, 0::bigint AS tp_mentions_read_seq
        FROM messages um
        WHERE cm.user_id IS NOT NULL
          AND c.last_seq > cm.last_feed_read_seq
          AND um.conversation_id = c.id
          AND um.thread_root_id IS NULL
          AND um.seq > cm.last_feed_read_seq
          AND um.author_id <> ${userId}::uuid
          AND (um.kind <> 'system' OR um.payload->>'event' = 'company_member_joined')
          AND um.deleted_at IS NULL
          AND NOT um.obliterated
        UNION ALL
        SELECT um.seq, um.urgent, um.kind, um.payload, um.mentioned_user_ids, um.reply_to_id, true AS is_edit_only, 0::bigint AS tp_mentions_read_seq
        FROM messages um
        WHERE cm.user_id IS NOT NULL
          AND c.last_edit_notified_at IS NOT NULL
          AND (cm.last_feed_read_at IS NULL OR c.last_edit_notified_at > cm.last_feed_read_at)
          AND um.conversation_id = c.id
          AND um.thread_root_id IS NULL
          AND um.seq <= cm.last_feed_read_seq
          AND um.edit_notified_at IS NOT NULL
          AND (cm.last_feed_read_at IS NULL OR um.edit_notified_at > cm.last_feed_read_at)
          AND um.author_id <> ${userId}::uuid
          AND um.kind <> 'system'
          AND um.deleted_at IS NULL
          AND NOT um.obliterated
        UNION ALL
        SELECT um.seq, um.urgent, um.kind, um.payload, um.mentioned_user_ids, um.reply_to_id, false AS is_edit_only, COALESCE(tp.mentions_read_seq, 0) AS tp_mentions_read_seq
        FROM thread_participants tp
        JOIN messages root ON root.id = tp.thread_root_id AND root.conversation_id = c.id
        JOIN messages um ON um.conversation_id = c.id
          AND um.thread_root_id = tp.thread_root_id
          AND um.seq > tp.last_read_seq
        WHERE cm.user_id IS NOT NULL
          AND tp.user_id = ${userId}::uuid
          AND c.last_seq > tp.last_read_seq
          AND um.author_id <> ${userId}::uuid
          AND (um.kind <> 'system' OR um.payload->>'event' = 'company_member_joined')
          AND um.deleted_at IS NULL
          AND NOT um.obliterated
      ) um
    ) ub ON true
  `;
};

const LIST_COLUMNS = (userId: string): Prisma.Sql => Prisma.sql`
  SELECT
    c.id, c.type, c.system_key, c.title, c.description, c.visibility, c.permissions, c.avatar_file_id,
    c.task_id, c.letter_id, c.project_id, c.node_id, c.entity_closed,
    c.last_message_at,
    ${ACTIVITY_EXPR(userId)} AS last_activity_at,
    cm.role, cm.pinned, cm.muted, cm.muted_until, cm.mute_mode, cm.snoozed, cm.hidden, cm.following,
    cm.last_feed_read_seq AS my_last_read_seq,
    d.text AS draft_text, d.revision AS draft_revision, d.updated_at AS draft_updated_at,
    (ub.unread_urgent + ub.unread_important + ub.unread_normal + ub.unread_quiet)::int AS unread_count,
    ub.unread_urgent, ub.unread_important, ub.unread_normal, ub.unread_quiet,
    COALESCE(ub.unread_mentions, 0)::int AS unread_mentions,
    COALESCE(ur.unread_reactions_count, 0)::int AS unread_reactions_count,
    lm.id AS lm_id, lm.seq AS lm_seq, lm.author_id AS lm_author_id,
    lm.client_message_id AS lm_client_message_id, lm.text AS lm_text,
    lm.text_format AS lm_text_format,
    lm.kind AS lm_kind, lm.payload AS lm_payload,
    lm.urgent AS lm_urgent,
    lm.reply_to_id AS lm_reply_to_id, lm.reply_snapshot AS lm_reply_snapshot,
    lm.thread_root_id AS lm_thread_root_id,
    lm.fwd_conversation_id AS lm_fwd_conversation_id, lm.fwd_message_id AS lm_fwd_message_id,
    lm.fwd_author_id AS lm_fwd_author_id, lm.fwd_thread_root_id AS lm_fwd_thread_root_id,
    lm.edited_at AS lm_edited_at, lm.edit_notified_at AS lm_edit_notified_at, lm.deleted_at AS lm_deleted_at, lm.created_at AS lm_created_at
`;

/** Единый `LATERAL` последнего живого несистемного ответа в наблюдаемых тредах канала (#1955):
 *  вычисляется ровно один раз на канал по partial-индексу `(conversation_id, thread_root_id, seq DESC)`
 *  и переиспользуется в `ACTIVITY_EXPR` (SELECT/WHERE/ORDER BY) и `LAST_MESSAGE_JOIN`. */
const WATCHED_THREAD_LAST_LATERAL = (userId: string): Prisma.Sql => Prisma.sql`
  LEFT JOIN LATERAL (
    SELECT tr.*
    FROM thread_participants tp
    JOIN messages root ON root.id = tp.thread_root_id AND root.conversation_id = c.id
    JOIN LATERAL (
      SELECT r.* FROM messages r
      WHERE r.conversation_id = c.id
        AND r.thread_root_id = tp.thread_root_id
        AND r.kind <> 'system'
        AND r.deleted_at IS NULL
        AND NOT r.obliterated
      ORDER BY r.seq DESC
      LIMIT 1
    ) tr ON true
    WHERE c.type = 'project_channel' AND tp.user_id = ${userId}::uuid
    ORDER BY tr.seq DESC
    LIMIT 1
  ) wt ON true`;

/** Последнее видимое сообщение строки списка (#1955): для обычных бесед — последний
 *  небесследно-удалённый корень; для каналов (`project_channel`) при наличии членства —
 *  более свежее по `seq` между последним постом ленты и уже вычисленным `wt`. */
const LAST_MESSAGE_JOIN = (includeWatchedThreads = true): Prisma.Sql =>
  includeWatchedThreads
    ? Prisma.sql`
      LEFT JOIN LATERAL (
        SELECT cand.* FROM (
          (
            SELECT m.* FROM messages m
            WHERE m.conversation_id = c.id AND m.thread_root_id IS NULL AND NOT m.obliterated
            ORDER BY m.seq DESC
            LIMIT 1
          )
          UNION ALL
          SELECT wt.* WHERE wt.id IS NOT NULL
        ) cand
        ORDER BY cand.seq DESC
        LIMIT 1
      ) lm ON true`
    : Prisma.sql`
      LEFT JOIN LATERAL (
        SELECT m.* FROM messages m
        WHERE m.conversation_id = c.id AND m.thread_root_id IS NULL AND NOT m.obliterated
        ORDER BY m.seq DESC
        LIMIT 1
      ) lm ON true`;

export {
  buildConversationSearchSql,
  buildExcludeDirectDeactivatedSql,
} from './conversations-list-search.sql.js';
import { UNREAD_REACTIONS_LATERAL } from './conversations-reactions.sql.js';

export const LIST_SELECT = (userId: string, extraSelect: Prisma.Sql = Prisma.empty): Prisma.Sql =>
  Prisma.sql`
  ${LIST_COLUMNS(userId)}${extraSelect}
  FROM conversation_members cm
  JOIN conversations c ON c.id = cm.conversation_id
  LEFT JOIN conversation_drafts d ON d.conversation_id = c.id AND d.user_id = ${userId}::uuid
  ${WATCHED_THREAD_LAST_LATERAL(userId)}
  ${UNREAD_BUCKETS_LATERAL(userId)}
  ${UNREAD_REACTIONS_LATERAL(userId)}
  ${LAST_MESSAGE_JOIN(true)}
`;

/** Строка беседы для читателя без членства (#433, #456, #1511): без непрочитанных, черновика и закрепления. */
export const LIST_SELECT_AS_READER = (userId: string, conversationId: string): Prisma.Sql =>
  Prisma.sql`
  ${LIST_COLUMNS(userId)}
  FROM (
    SELECT ${userId}::uuid AS user_id, 'member'::text AS role, false AS pinned,
           false AS muted, NULL::timestamptz AS muted_until, 'all'::text AS mute_mode,
           false AS snoozed, false AS hidden, false AS following,
           COALESCE((SELECT c2.last_seq FROM conversations c2 WHERE c2.id = ${conversationId}::uuid), 0)::bigint AS last_read_seq,
           COALESCE((SELECT c2.last_seq FROM conversations c2 WHERE c2.id = ${conversationId}::uuid), 0)::bigint AS last_feed_read_seq,
           0::bigint AS mentions_read_seq,
           'infinity'::timestamptz AS last_read_at
  ) cm
  JOIN conversations c ON c.id = ${conversationId}::uuid
  LEFT JOIN conversation_drafts d ON false
  CROSS JOIN (SELECT NULL::timestamptz AS created_at) wt
  CROSS JOIN (SELECT 0::int AS unread_urgent, 0::int AS unread_important, 0::int AS unread_normal, 0::int AS unread_quiet, 0::int AS unread_mentions) ub
  CROSS JOIN (SELECT 0::int AS unread_reactions_count) ur
  ${LAST_MESSAGE_JOIN(false)}
`;
