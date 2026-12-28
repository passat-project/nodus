import { Prisma } from '../../../generated/prisma/client.js';
import { escapeLikePattern } from '../../../core/database/like-pattern.js';
import { buildSmartSearchSql } from '../../../core/search/smart-search-sql.js';
import { uuidArraySql } from './letter-journal-sql.js';

/**
 * Единый SQL-предикат поиска по реестру писем (#1964):
 * многословный поиск в любом порядке с `ё ↔ е`, игнорированием дефисов/слэшей в рег. номерах,
 * номерах корреспондента и приложенных номерах + совпадение по `counterparty_id`.
 */
export function buildLetterSearchSql(
  search: string,
  counterpartyIds: readonly string[],
): Prisma.Sql {
  return buildSmartSearchSql(
    search,
    [
      { expr: Prisma.sql`l.subject` },
      { expr: Prisma.sql`l.reg_number`, compact: true },
      { expr: Prisma.sql`l.their_number`, compact: true },
    ],
    {
      extraTokenPredicate: (token) => {
        const rawPat = `%${escapeLikePattern(token.raw)}%`;
        const compactPat =
          token.compact.length > 0 ? `%${escapeLikePattern(token.compact)}%` : null;
        return Prisma.sql`EXISTS (
          SELECT 1 FROM letter_attached_refs lar
          WHERE lar.letter_id = l.id
            AND (
              replace(lower(COALESCE(lar.number, '')), 'ё', 'е') LIKE ${rawPat} ESCAPE '\\'
              ${
                compactPat
                  ? Prisma.sql`OR regexp_replace(replace(lower(COALESCE(lar.number, '')), 'ё', 'е'), '[^[:alnum:]]+', '', 'g') LIKE ${compactPat} ESCAPE '\\'`
                  : Prisma.empty
              }
            )
        )`;
      },
      extraWholeQueryPredicate:
        counterpartyIds.length > 0
          ? Prisma.sql`l.counterparty_id = ANY(${uuidArraySql(counterpartyIds)})`
          : null,
    },
  );
}
