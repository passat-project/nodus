import type { ListNotificationsQuery, NotificationCategoriesSettings } from '@nodus/contracts';

import { runPaginatedWithLayoutFallback } from '../../core/search/layout-fallback.helper.js';
import type { NotificationsRepository } from './notifications.repository.js';

/**
 * Загружает страницу журнала уведомлений с автосменой раскладки клавиатуры при пустом
 * результате поиска по `q` (кроме инкрементальной дельты `afterSeq`, #1807).
 */
export async function listNotificationsWithLayout(
  repo: NotificationsRepository,
  userId: string,
  query: ListNotificationsQuery,
  categories?: NotificationCategoriesSettings,
) {
  const callList = (q: ListNotificationsQuery) =>
    categories !== undefined ? repo.list(userId, q, categories) : repo.list(userId, q);
  if (query.afterSeq !== undefined) {
    return callList(query);
  }
  const buildQuery = (effectiveQ: string): ListNotificationsQuery =>
    query.q !== undefined && effectiveQ !== query.q ? { ...query, q: effectiveQ } : query;
  const { result } = await runPaginatedWithLayoutFallback(
    query.q,
    query.cursor !== undefined,
    (effectiveQ) => callList(buildQuery(effectiveQ)),
    (res) => res.rows.length === 0,
    (originalQ) =>
      callList({ ...query, q: originalQ, cursor: undefined, limit: 1 }).then(
        (res) => res.rows.length > 0,
      ),
  );
  return result;
}
