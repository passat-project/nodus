import { useQuery } from '@tanstack/react-query';
import type { ReportSection, ReportSummary } from '@nodus/contracts';

import { api } from '../api-client.js';
import { reportsAvailable } from '../api/reports-available.js';
import { reportKeys } from '../api/reports-keys.js';

export interface ProjectReportOptionsParams {
  enabled?: boolean;
  /** Строго `'templates'` для пикера «Вкладки по умолчанию» типа проекта (I8/валидация API). */
  section?: ReportSection;
  /** Текущий `projectId` карточки проекта — отсекает проектные отчёты чужих проектов. */
  projectId?: string;
}

/**
 * Лёгкий хук списка проектных отчётов/шаблонов без импорта BI-движка `shared/dashboard`
 * (удерживает стартовый бандл портала свободным от ECharts/конструктора, PERF #1466).
 */
export function useProjectReportOptions(params: ProjectReportOptionsParams | boolean = true) {
  const opts: ProjectReportOptionsParams =
    typeof params === 'boolean' ? { enabled: params } : params;
  const enabled = opts.enabled ?? true;
  const queryParams = {
    scopeKind: 'project',
    ...(opts.section ? { section: opts.section } : {}),
  };

  return useQuery({
    queryKey: reportKeys.list({
      ...queryParams,
      ...(opts.projectId ? { projectId: opts.projectId } : {}),
    }),
    queryFn: async ({ signal }) => {
      const qs = new URLSearchParams({ scopeKind: 'project' });
      if (opts.section) qs.set('section', opts.section);
      const res = await api<{ items: ReportSummary[] }>(`/reports?${qs.toString()}`, { signal });
      if (!opts.projectId) return res.items;
      // В карточке конкретного проекта отсекаем чужие проектные отчёты других проектов.
      return res.items.filter(
        (item) => item.section !== 'project' || item.projectId === opts.projectId,
      );
    },
    enabled: enabled && reportsAvailable(),
    staleTime: 30_000,
  });
}
