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

/** Активность беседы (#215) — единое выражение для выдачи, ORDER BY и keyset-курсора. */
export const ACTIVITY_EXPR = (userId: string): Prisma.Sql => Prisma.sql`
  CASE WHEN c.type = 'direct' AND c.user_min = c.user_max AND c.user_min = ${userId}::uuid
    THEN GREATEST(
      c.last_message_at,
      (SELECT max(f.created_at) FROM favorites f WHERE f.user_id = ${userId}::uuid)
    )
    ELSE c.last_message_at
  END`;

/** Условие «важное сообщение (`high`)» внутри `UNREAD_BUCKETS_LATERAL` (#456, Р4, #1677):
 *  личка, `@упоминания` / `@all` и прямые ответы (`reply`) на сообщения пользователя.
 *  Обычные ответы в наблюдаемых тредах канала без упоминания/реплая считаются `normal`. */
const IMPORTANT_PREDICATE = (userId: string): Prisma.Sql => Prisma.sql`(
  c.type = 'direct'
  OR (um.mentioned_user_ids IS NOT NULL AND (
    um.mentioned_user_ids @> to_jsonb(${userId}::text)
    OR um.mentioned_user_ids @> to_jsonb('all'::text)
  ))
  OR (um.reply_to_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM messages rm WHERE rm.id = um.reply_to_id AND rm.author_id = ${userId}::uuid
  ))
)`;

/**
 * Условие включения `unread_quiet` в агрегированные счётчики (рейка, вкладки, проекты,
 * сводки вкладок «Задачи»/«Письма»): у закрытых задач и писем (`entity_closed = true`)
 * тихие непрочитанные (например, переходы статусов) скрыты из основных списков (#1511),
 * поэтому не должны зажигать фантомную серую точку, которую нельзя найти и прочитать.
 */
export const NOT_CLOSED_ENTITY_QUIET_SQL = Prisma.sql`NOT (c.type IN ('task', 'letter') AND c.entity_closed = true)`;

/**
 * Единый `LATERAL` для 4 бакетов непрочитанных (#456, Р4) одним range-сканом
 * `(conversation_id, seq)`:
 * - `unread_urgent`: срочные с молнией (`um.urgent = true`, пробивают Mute и `following=false`);
 * - `unread_important`: личка, `@упоминания` и прямые ответы на мои сообщения (если `!muted`);
 * - `unread_normal`: обычные `text`/`poll` (и ответы в наблюдаемых тредах Канала без упоминания/реплая) в незамьюченных беседах с `following = true`;
 * - `unread_quiet`: замьюченные (кроме `urgent`) и системные блоки переходов (`following = true`).
 * При `cm.snoozed = true` все 4 бакета равны `0`.
 */
export const UNREAD_BUCKETS_LATERAL = (userId: string): Prisma.Sql => {
  const imp = IMPORTANT_PREDICATE(userId);
  // Предикат «строка попала в непрочитанные только из-за осознанной правки» (#1624):
  // такие строки всегда идут в серый счётчик `unread_normal` (или `unread_quiet` при mute),
  // не зажигая красный `unread_urgent` или синий `unread_important` (даже в личке).
  const isEditOnly = Prisma.sql`
    (CASE
      WHEN c.type = 'project_channel' AND um.thread_root_id IS NULL THEN um.seq <= cm.last_feed_read_seq
      WHEN c.type = 'project_channel' AND um.thread_root_id IS NOT NULL THEN false
      ELSE um.seq <= cm.last_read_seq
    END)
  `;
  return Prisma.sql`
    LEFT JOIN LATERAL (
      SELECT
        CASE WHEN cm.snoozed THEN 0 ELSE COUNT(*) FILTER (
          WHERE um.urgent = true AND NOT ${isEditOnly}
        )::int END AS unread_urgent,
        CASE WHEN cm.snoozed THEN 0 ELSE COUNT(*) FILTER (
          WHERE NOT um.urgent AND NOT ${isEditOnly} AND um.kind <> 'system' AND NOT cm.muted AND ${imp}
        )::int END AS unread_important,
        CASE WHEN cm.snoozed THEN 0 ELSE COUNT(*) FILTER (
          WHERE NOT cm.muted AND cm.following = true
            AND (
              (${isEditOnly} AND um.kind <> 'system')
              OR (NOT ${isEditOnly} AND NOT um.urgent AND um.kind IN ('text', 'poll') AND NOT ${imp})
            )
        )::int END AS unread_normal,
        CASE WHEN cm.snoozed THEN 0 ELSE COUNT(*) FILTER (
          WHERE cm.following = true
            AND (
              (${isEditOnly} AND um.kind <> 'system' AND cm.muted = true)
              OR (
                NOT ${isEditOnly} AND NOT um.urgent
                AND (
                  (um.kind = 'system' AND um.payload->>'event' = 'company_member_joined')
                  OR (um.kind <> 'system'
                      AND (cm.muted = true OR um.kind NOT IN ('text', 'poll'))
                      AND NOT (NOT cm.muted AND ${imp}))
                )
              )
            )
        )::int END AS unread_quiet
      FROM messages um
      WHERE NOT cm.snoozed
        AND (c.type = 'project_channel'
             OR c.last_seq > cm.last_read_seq
             OR (c.last_edit_notified_at IS NOT NULL
                 AND (cm.last_read_at IS NULL OR c.last_edit_notified_at > cm.last_read_at)))
        AND um.conversation_id = c.id
        AND um.author_id <> ${userId}::uuid
        AND (um.kind <> 'system' OR um.payload->>'event' = 'company_member_joined')
        AND um.deleted_at IS NULL
        AND NOT um.obliterated
        AND (
          CASE
            WHEN c.type = 'project_channel' AND um.thread_root_id IS NULL THEN
              um.seq > cm.last_feed_read_seq
              OR (um.edit_notified_at IS NOT NULL
                  AND (cm.last_feed_read_at IS NULL OR um.edit_notified_at > cm.last_feed_read_at))
            WHEN c.type = 'project_channel' AND um.thread_root_id IS NOT NULL THEN
              EXISTS (
                SELECT 1 FROM thread_participants tp
                WHERE tp.thread_root_id = um.thread_root_id
                  AND tp.user_id = ${userId}::uuid
                  AND um.seq > tp.last_read_seq)
            ELSE
              um.seq > cm.last_read_seq
              OR (um.edit_notified_at IS NOT NULL
                  AND (cm.last_read_at IS NULL OR um.edit_notified_at > cm.last_read_at))
          END
        )
    ) ub ON true
  `;
};

const LIST_COLUMNS = (userId: string): Prisma.Sql => Prisma.sql`
  SELECT
    c.id, c.type, c.system_key, c.title, c.description, c.visibility, c.permissions, c.avatar_file_id,
    c.task_id, c.letter_id, c.project_id, c.node_id, c.entity_closed,
    c.last_message_at,
    ${ACTIVITY_EXPR(userId)} AS last_activity_at,
    cm.role, cm.pinned, cm.muted, cm.snoozed, cm.hidden, cm.following,
    CASE WHEN c.type = 'project_channel' THEN cm.last_feed_read_seq ELSE cm.last_read_seq END AS my_last_read_seq,
    d.text AS draft_text, d.revision AS draft_revision, d.updated_at AS draft_updated_at,
    (ub.unread_urgent + ub.unread_important + ub.unread_normal + ub.unread_quiet)::int AS unread_count,
    ub.unread_urgent, ub.unread_important, ub.unread_normal, ub.unread_quiet,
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

const LAST_MESSAGE_JOIN = Prisma.sql`
  LEFT JOIN LATERAL (
    SELECT m.* FROM messages m
    WHERE m.conversation_id = c.id AND m.thread_root_id IS NULL AND NOT m.obliterated
    ORDER BY m.seq DESC
    LIMIT 1
  ) lm ON true
`;

/**
 * Исключает из обычного списка (и сводки непрочитанных) личные чаты 1-на-1
 * с уволенными сотрудниками (#1686, модель Mattermost/Битрикс24).
 * «Избранное» (`user_min = user_max`) и поиск по имени не затрагиваются.
 */
export function buildExcludeDirectDeactivatedSql(
  userId: string,
  deactivatedUserIds: readonly string[],
): Prisma.Sql | null {
  if (deactivatedUserIds.length === 0) return null;
  const ids = [...deactivatedUserIds];
  return Prisma.sql`NOT (
    c.type = 'direct'
    AND c.user_min <> c.user_max
    AND (
      (c.user_min = ${userId}::uuid AND c.user_max = ANY(${ids}::uuid[]))
      OR (c.user_max = ${userId}::uuid AND c.user_min = ANY(${ids}::uuid[]))
    )
  )`;
}

/** SQL-фрагменты поиска бесед (#956, #1196, #1686): разделение на прямые совпадения и по участию. */
export function buildConversationSearchSql(
  userId: string,
  opts: {
    searchTitle: string;
    /** Только активные сотрудники (для поиска групповых бесед по участию). */
    searchUserIds?: string[];
    /** Все сотрудники включая уволенных (для поиска существующих `direct`-чатов). */
    searchDirectUserIds?: string[];
    searchTaskIds?: string[];
    searchLetterIds?: string[];
    /** Запрос совпал с названием «Избранное» (#1800): искать свою беседу с собой. */
    searchNotes?: boolean;
  },
): {
  where: Prisma.Sql;
  extraSelect: Prisma.Sql;
  rankExpr: Prisma.Sql;
} {
  const like = `%${opts.searchTitle}%`;
  const searchUserIds = opts.searchUserIds ?? [];
  const searchDirectUserIds = opts.searchDirectUserIds ?? searchUserIds;
  const searchTaskIds = opts.searchTaskIds ?? [];
  const searchLetterIds = opts.searchLetterIds ?? [];
  const directParts: Prisma.Sql[] = [Prisma.sql`c.title ILIKE ${like}`];
  if (opts.searchNotes) {
    // «Избранное» (direct с собой, #171): title в БД NULL, название отображается из i18n.
    directParts.push(
      Prisma.sql`(
        c.type = 'direct'
        AND c.user_min = ${userId}::uuid
        AND c.user_max = ${userId}::uuid
      )`,
    );
  }
  if (searchDirectUserIds.length > 0) {
    directParts.push(Prisma.sql`(
      c.type = 'direct'
      AND EXISTS (
        SELECT 1 FROM conversation_members sm
        WHERE sm.conversation_id = c.id
          AND sm.user_id = ANY(${searchDirectUserIds}::uuid[])
          AND (sm.user_id <> ${userId}::uuid OR c.user_min = c.user_max)
      )
    )`);
  }
  if (searchTaskIds.length > 0) {
    directParts.push(Prisma.sql`c.task_id = ANY(${searchTaskIds}::uuid[])`);
  }
  if (searchLetterIds.length > 0) {
    directParts.push(Prisma.sql`c.letter_id = ANY(${searchLetterIds}::uuid[])`);
  }
  const directMatchExpr = Prisma.sql`(${Prisma.join(directParts, ' OR ')})`;
  const memberMatchExpr =
    searchUserIds.length > 0
      ? Prisma.sql`(
          c.type <> 'direct'
          AND EXISTS (
            SELECT 1 FROM conversation_members sm
            WHERE sm.conversation_id = c.id
              AND sm.user_id <> ${userId}::uuid
              AND sm.user_id = ANY(${searchUserIds}::uuid[])
          )
        )`
      : null;
  return {
    where: memberMatchExpr
      ? Prisma.sql`(${directMatchExpr} OR ${memberMatchExpr})`
      : directMatchExpr,
    extraSelect: Prisma.sql`, CASE WHEN ${directMatchExpr} THEN 'direct' ELSE 'member' END AS search_match`,
    rankExpr: Prisma.sql`(CASE WHEN ${directMatchExpr} THEN 0 ELSE 1 END)`,
  };
}

export const LIST_SELECT = (userId: string, extraSelect: Prisma.Sql = Prisma.empty): Prisma.Sql =>
  Prisma.sql`
  ${LIST_COLUMNS(userId)}${extraSelect}
  FROM conversation_members cm
  JOIN conversations c ON c.id = cm.conversation_id
  LEFT JOIN conversation_drafts d ON d.conversation_id = c.id AND d.user_id = ${userId}::uuid
  ${UNREAD_BUCKETS_LATERAL(userId)}
  ${LAST_MESSAGE_JOIN}
`;

/** Строка беседы для читателя без членства (#433, #456, #1511): без непрочитанных, черновика и закрепления. */
export const LIST_SELECT_AS_READER = (userId: string, conversationId: string): Prisma.Sql =>
  Prisma.sql`
  ${LIST_COLUMNS(userId)}
  FROM (
    SELECT ${userId}::uuid AS user_id, 'member'::text AS role, false AS pinned,
           false AS muted, false AS snoozed, false AS hidden, false AS following,
           COALESCE((SELECT c2.last_seq FROM conversations c2 WHERE c2.id = ${conversationId}::uuid), 0)::bigint AS last_read_seq,
           COALESCE((SELECT c2.last_seq FROM conversations c2 WHERE c2.id = ${conversationId}::uuid), 0)::bigint AS last_feed_read_seq,
           'infinity'::timestamptz AS last_read_at
  ) cm
  JOIN conversations c ON c.id = ${conversationId}::uuid
  LEFT JOIN conversation_drafts d ON false
  CROSS JOIN (SELECT 0::int AS unread_urgent, 0::int AS unread_important, 0::int AS unread_normal, 0::int AS unread_quiet) ub
  ${LAST_MESSAGE_JOIN}
`;
