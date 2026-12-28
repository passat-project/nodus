import { Prisma } from '../../../generated/prisma/client.js';
import { buildSmartSearchSql } from '../../../core/search/smart-search-sql.js';

/**
 * SQL-фильтры поиска и исключения уволенных для списка бесед (#956, #1196, #1686).
 * Вынесены из `conversations-list.select.ts` для соблюдения I5 (≤ 300 строк).
 */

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
  const searchUserIds = opts.searchUserIds ?? [];
  const searchDirectUserIds = opts.searchDirectUserIds ?? searchUserIds;
  const searchTaskIds = opts.searchTaskIds ?? [];
  const searchLetterIds = opts.searchLetterIds ?? [];
  const directParts: Prisma.Sql[] = [
    buildSmartSearchSql(opts.searchTitle, [{ expr: Prisma.sql`c.title`, compact: true }]),
  ];
  // «Избранное» (direct с собой, #171): title в БД NULL, название отображается из i18n (#1800).
  if (opts.searchNotes) {
    directParts.push(
      Prisma.sql`(c.type = 'direct' AND c.user_min = ${userId}::uuid AND c.user_max = ${userId}::uuid)`,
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
