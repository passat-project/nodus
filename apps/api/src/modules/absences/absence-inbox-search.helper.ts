import { classifyAbsenceUrgency, type AbsenceSettings } from '@nodus/contracts';

import { encodeCursor } from '../../core/pagination/cursor.util.js';
import { runPaginatedWithLayoutFallback } from '../../core/search/layout-fallback.helper.js';
import type {
  AbsenceRequestsRepository,
  AbsenceWithEmployeeRecord,
} from './absence-requests.repository.js';

/** Параметры выборки входящих заявок без поисковой строки и пагинации. */
type InboxBaseFilter = Omit<
  Parameters<AbsenceRequestsRepository['findInboxRequests']>[0],
  'search' | 'after' | 'take'
>;

/**
 * Загружает страницу входящих заявок на отсутствие с автосменой раскладки клавиатуры
 * при пустой выдаче (`0` результатов) и защитой 2-й+ страницы через probe (#1807).
 */
export async function findInboxRequestsWithLayout(
  repo: Pick<AbsenceRequestsRepository, 'findInboxRequests'>,
  baseFilter: InboxBaseFilter,
  opts: {
    search: string | undefined;
    after: Parameters<AbsenceRequestsRepository['findInboxRequests']>[0]['after'];
    limit: number;
    settings: AbsenceSettings;
    today: string;
  },
) {
  const { result: rows } = await runPaginatedWithLayoutFallback(
    opts.search,
    Boolean(opts.after),
    (s) =>
      repo.findInboxRequests({
        ...baseFilter,
        search: opts.search ? s : undefined,
        after: opts.after,
        take: opts.limit + 1,
      }),
    (items) => items.length === 0,
    async (s) => (await repo.findInboxRequests({ ...baseFilter, search: s, take: 1 })).length > 0,
  );
  const hasMore = rows.length > opts.limit;
  const slice = hasMore ? rows.slice(0, opts.limit) : rows;
  const last = slice.at(-1);
  const nextCursor =
    hasMore && last ? encodeCursor({ startDate: last.startDate, id: last.id }) : null;
  const page = slice.map((row: AbsenceWithEmployeeRecord) => ({
    row,
    urgency: classifyAbsenceUrgency(row, opts.settings, opts.today),
    unread: false,
  }));
  return { page, nextCursor };
}
