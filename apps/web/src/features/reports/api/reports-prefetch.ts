import type { QueryClient } from '@tanstack/react-query';
import type {
  Paginated,
  ReportDetail,
  ReportSection,
  ReportSummary,
  ReportTreeResponse,
} from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';
import { reportKeys } from '../../../shared/api/reports-keys.js';

const TREE_SECTIONS: readonly ReportSection[] = ['shared', 'personal', 'templates'];
const SLOW_NETWORK_TYPES = new Set(['slow-2g', '2g']);

/** Проверяет, что браузер не экономит трафик и не сидит на 2G (защита от лишних hover-префетчей). */
export function allowsNetworkPrefetch(): boolean {
  if (typeof navigator === 'undefined') return true;
  const conn = (
    navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }
  ).connection;
  if (!conn) return true;
  return !conn.saveData && !SLOW_NETWORK_TYPES.has(conn.effectiveType ?? '');
}

/**
 * Прогревает детальный документ одного отчёта в кэш TanStack Query (#1466):
 * вызывается при наведении (после intent-задержки) / фокусе на строку дерева и в фоновом
 * прогреве раздела, чтобы переключение отчётов происходило мгновенно без мерцания и скелетонов.
 */
export function prefetchReportDetail(queryClient: QueryClient, id: string): Promise<void> {
  if (!allowsNetworkPrefetch()) return Promise.resolve();
  return queryClient
    .prefetchQuery({
      queryKey: reportKeys.detail(id),
      queryFn: ({ signal }) => api<ReportDetail>(`/reports/${id}`, { signal }),
      staleTime: 30_000,
    })
    .catch(() => undefined);
}

/**
 * Лёгкий прогрев кэша раздела «Отчёты» (#1051, #1466):
 * заранее подгружает деревья вкладок (`shared`, `personal`, `templates`), список шаблонов
 * для диалога «Новый отчёт» и первые отчёты вкладок без импорта тяжёлых чанков графиков.
 */
export async function prefetchReportsWorkspace(queryClient: QueryClient): Promise<void> {
  const trees = await Promise.all(
    TREE_SECTIONS.map((section) =>
      queryClient
        .fetchQuery({
          queryKey: reportKeys.tree(section),
          queryFn: ({ signal }) =>
            api<ReportTreeResponse>(`/reports/tree?section=${encodeURIComponent(section)}`, {
              signal,
            }),
          staleTime: 30_000,
        })
        .catch(() => null),
    ),
  );

  // Список шаблонов нужен диалогу «Новый отчёт» сразу при открытии, без скачка высоты.
  const templatesPrefetch = queryClient
    .prefetchQuery({
      queryKey: reportKeys.list({ section: 'templates' }),
      queryFn: ({ signal }) =>
        api<Paginated<ReportSummary>>('/reports?section=templates', { signal }),
      staleTime: 30_000,
    })
    .catch(() => undefined);

  // Прогреваем первый отчёт каждой вкладки, чтобы первое переключение шло мгновенно из кэша.
  const firstIds = [
    ...new Set(
      trees
        .map((t) => t?.reports[0]?.id ?? t?.sharedWithMe[0]?.id ?? t?.favorites[0]?.id)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  await Promise.all([
    templatesPrefetch,
    ...firstIds.map((id) => prefetchReportDetail(queryClient, id)),
  ]);
}
