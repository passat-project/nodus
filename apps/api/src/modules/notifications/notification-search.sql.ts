import { prepareSmartSearchTokens } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import type { UserProfileReader } from '../../core/ports/user-profile.port.js';
import { buildSmartSearchSql } from '../../core/search/smart-search-sql.js';

/** Лимит сотрудников на токен при умном поиске уведомлений по ФИО автора (#2021). */
const SEARCH_ACTOR_LIMIT = 200;
/** Минимальная длина токена для поиска по ФИО (отсекает предлоги «в», «и», «с»). */
const MIN_ACTOR_TOKEN_LENGTH = 2;
/** Максимум токенов, по которым выполняется последовательный поиск по ФИО автора. */
const MAX_ACTOR_SEARCH_TOKENS = 4;

/**
 * Строит единый умный SQL-предикат поиска по журналу уведомлений (#1964, #2021):
 * многословный поиск в любом порядке (`ё ↔ е`, игнор разделителей для шифров/номеров)
 * по `preview`, `urgent_text`, `subject_title`, `conversation_title` и ФИО автора
 * (`actor_id` через read-порт `USER_PROFILE_READER`, без прямого `JOIN users`, I3/ADR-0012).
 *
 * Запросы по ФИО выполняются последовательно не более чем по 4 токенам длиной ≥ 2,
 * используя лёгкий `searchAllIdsByDisplayName` (без генерации подписанных аватаров).
 */
export async function buildNotificationSearchSql(
  rawQuery: string,
  userProfiles: UserProfileReader,
): Promise<Prisma.Sql> {
  const tokens = prepareSmartSearchTokens(rawQuery);
  const searchIds = userProfiles.searchAllIdsByDisplayName
    ? (q: string) => userProfiles.searchAllIdsByDisplayName!(q, SEARCH_ACTOR_LIMIT)
    : userProfiles.searchAllByDisplayName
      ? async (q: string) =>
          (await userProfiles.searchAllByDisplayName!(q, SEARCH_ACTOR_LIMIT)).map((u) => u.id)
      : userProfiles.searchByDisplayName
        ? async (q: string) =>
            (await userProfiles.searchByDisplayName!(q, SEARCH_ACTOR_LIMIT)).map((u) => u.id)
        : null;
  const actorIdsByToken = new Map<string, string[]>();
  if (searchIds && tokens.length > 0) {
    const actorTokens = [...new Set(tokens.map((t) => t.raw))]
      .filter((tokenRaw) => tokenRaw.length >= MIN_ACTOR_TOKEN_LENGTH)
      .slice(0, MAX_ACTOR_SEARCH_TOKENS);
    for (const tokenRaw of actorTokens) {
      const ids = await searchIds(tokenRaw);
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
