import { prepareSmartSearchTokens } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import type { UserProfileReader } from '../../core/ports/user-profile.port.js';
import { buildSmartSearchSql } from '../../core/search/smart-search-sql.js';

/** Лимит сотрудников на токен при умном поиске уведомлений по ФИО автора (#2021). */
const SEARCH_ACTOR_LIMIT = 200;

/**
 * Строит единый умный SQL-предикат поиска по журналу уведомлений (#1964, #2021):
 * многословный поиск в любом порядке (`ё ↔ е`, игнор разделителей для шифров/номеров)
 * по `preview`, `urgent_text`, `subject_title`, `conversation_title` и ФИО автора
 * (`actor_id` через read-порт `USER_PROFILE_READER`, без прямого `JOIN users`, I3/ADR-0012).
 */
export async function buildNotificationSearchSql(
  rawQuery: string,
  userProfiles: UserProfileReader,
): Promise<Prisma.Sql> {
  const tokens = prepareSmartSearchTokens(rawQuery);
  const searchUsers =
    userProfiles.searchAllByDisplayName?.bind(userProfiles) ??
    userProfiles.searchByDisplayName?.bind(userProfiles);
  const actorIdsByToken = new Map<string, string[]>();
  if (searchUsers && tokens.length > 0) {
    const uniqueTokens = [...new Set(tokens.map((t) => t.raw))];
    const matches = await Promise.all(
      uniqueTokens.map(
        async (tokenRaw) =>
          [tokenRaw, (await searchUsers(tokenRaw, SEARCH_ACTOR_LIMIT)).map((u) => u.id)] as const,
      ),
    );
    for (const [tokenRaw, ids] of matches) {
      if (ids.length > 0) actorIdsByToken.set(tokenRaw, ids);
    }
  }
  return buildSmartSearchSql(
    rawQuery,
    [
      { expr: Prisma.sql`preview` },
      { expr: Prisma.sql`urgent_text` },
      { expr: Prisma.sql`subject_title`, compact: true },
      { expr: Prisma.sql`conversation_title`, compact: true },
    ],
    {
      extraTokenPredicate: (token) => {
        const ids = actorIdsByToken.get(token.raw);
        return ids && ids.length > 0 ? Prisma.sql`actor_id = ANY(${ids}::uuid[])` : null;
      },
    },
  );
}
