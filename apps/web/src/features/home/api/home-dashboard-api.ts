import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  BiBuilderSchemaResponse,
  DashboardResponse,
  DashboardSourcesResponse,
  DrilldownQueryBody,
  DrilldownResponse,
  ReportDetail,
  SaveDashboardBody,
  WidgetQueryBody,
  WidgetQueryResult,
} from '@nodus/contracts';

import { api, apiBlob, apiUpload } from '../../../shared/api-client.js';
import { homeKeys } from '../../../shared/api/home-keys.js';
import { reportKeys } from '../../../shared/api/reports-keys.js';

export { buildWidgetQuery, canonicalWidgetQueryKey } from '../../../shared/dashboard/index.js';

/** Загрузка текущего документа корпоративной Главной. */
export function useHomeDashboard() {
  return useQuery({
    queryKey: homeKeys.dashboard(),
    queryFn: ({ signal }) => api<DashboardResponse>('/home/dashboard', { signal }),
    staleTime: 60_000,
  });
}

/** Каталог доступных BI-источников, метрик и открытых каналов новостей (для редактора). */
export function useHomeSources(enabled: boolean) {
  return useQuery({
    queryKey: homeKeys.sources(),
    queryFn: ({ signal }) => api<DashboardSourcesResponse>('/home/sources', { signal }),
    enabled,
    staleTime: 120_000,
  });
}

/** Схема сущностей и полей конструктора (загружается при входе в редактирование). */
export function useHomeBuilderSchema(enabled: boolean) {
  return useQuery({
    queryKey: reportKeys.builderSchema(),
    queryFn: ({ signal }) => api<BiBuilderSchemaResponse>('/reports/builder/schema', { signal }),
    enabled,
    staleTime: 120_000,
    retry: false,
  });
}

/** Выполнение BI-запроса виджета на Главной. */
export function queryHomeWidget(body: WidgetQueryBody, signal?: AbortSignal) {
  return api<WidgetQueryResult>('/home/widgets/query', {
    method: 'POST',
    body,
    signal,
  });
}

/** Выполнение Drill-down запроса («Показать записи») на Главной. */
export function drilldownHomeWidget(body: DrilldownQueryBody, signal?: AbortSignal) {
  return api<DrilldownResponse>('/home/widgets/drilldown', {
    method: 'POST',
    body,
    signal,
  });
}

/** Загрузка изображения для медиа-виджета Главной (работает даже при выключенном `reports`, C10). */
export async function uploadHomeMedia(file: File): Promise<{ fileId: string; url: string }> {
  const form = new FormData();
  form.append('size', String(file.size));
  form.append('file', file);
  return apiUpload<{ fileId: string; url: string }>('/home/media', form);
}

/** Серверный экспорт Главной (или одного виджета) в Excel `.xlsx`. */
export async function exportHomeXlsx(widgetId?: string): Promise<void> {
  const { blob, fileName } = await apiBlob('/home/dashboard/export.xlsx', {
    method: 'POST',
    body: widgetId ? { widgetId } : {},
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName || 'nodus-home.xlsx';
  a.click();
  URL.revokeObjectURL(url);
}

/** Сохранение корпоративного дашборда Главной с проверкой ревизии (`409` при конфликте). */
export function useSaveHomeDashboard() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: SaveDashboardBody) =>
      api<DashboardResponse>('/home/dashboard', {
        method: 'PUT',
        body,
      }),
    onSuccess: (saved) => {
      qc.setQueryData(homeKeys.dashboard(), saved);
    },
  });
}

/** Сброс Главной к системному шаблону по умолчанию. */
export function useResetHomeDashboard() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<DashboardResponse>('/home/dashboard/reset', {
        method: 'POST',
        body: {},
      }),
    onSuccess: (resetDoc) => {
      qc.setQueryData(homeKeys.dashboard(), resetDoc);
    },
  });
}

/** Копирование раскладки Главной в «Мои отчёты» для личной настройки (Р4 #1466). */
export function useCopyHomeToMyReports() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<ReportDetail>('/reports', {
        method: 'POST',
        body: {
          title: 'Моя копия Главной',
          section: 'personal',
          scopeKind: 'company',
          copyFromHome: true,
        },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: reportKeys.trees() });
    },
  });
}
