import type {
  BiBuilderSchemaResponse,
  CreateReportBody,
  CreateReportFolderBody,
  DashboardSourcesResponse,
  DrilldownQueryBody,
  DrilldownResponse,
  ExportReportBody,
  ReportDetail,
  ReportFolder,
  ReportSection,
  ReportShareRule,
  ReportSummary,
  ReportTreeResponse,
  ReportUsageResponse,
  SaveDashboardBody,
  UpdateReportBody,
  UpdateReportFolderBody,
  UpdateReportSharesBody,
  WidgetQueryBody,
  WidgetQueryResult,
} from '@nodus/contracts';

import { api, apiUpload } from '../../../shared/api-client.js';
import { downloadSessionApiBlob } from '../../../shared/lib/download-blob.js';

/** Загрузка дерева папок и отчётов для вкладки (`shared` | `personal` | `templates`). */
export function fetchReportTree(section: ReportSection, signal?: AbortSignal) {
  return api<ReportTreeResponse>(`/reports/tree?section=${encodeURIComponent(section)}`, {
    signal,
  });
}

/** Плоский список доступных отчётов/шаблонов (в т.ч. для пикеров в Проектах и Типах проектов). */
export function fetchReportsList(
  params: { section?: ReportSection; scopeKind?: string; projectId?: string },
  signal?: AbortSignal,
) {
  const sp = new URLSearchParams();
  if (params.section) sp.set('section', params.section);
  if (params.scopeKind) sp.set('scopeKind', params.scopeKind);
  if (params.projectId) sp.set('projectId', params.projectId);
  const qs = sp.toString();
  return api<{ items: ReportSummary[] }>(`/reports${qs ? `?${qs}` : ''}`, { signal });
}

/** Загрузка детального отчёта с документом `dashboards` (v2) и правами доступа. */
export function fetchReportDetail(id: string, signal?: AbortSignal) {
  return api<ReportDetail>(`/reports/${id}`, { signal });
}

/** Создание нового отчёта (пустого, по шаблону или копией). */
export function createReport(body: CreateReportBody) {
  return api<ReportDetail>('/reports', { method: 'POST', body });
}

/** Обновление метаданных отчёта (название, описание, папка, иконка). */
export function updateReportMeta(id: string, body: UpdateReportBody) {
  return api<ReportDetail>(`/reports/${id}`, { method: 'PATCH', body });
}

/** Сохранение документа полотна отчёта с оптимистичной блокировкой ревизии. */
export function saveReportDocument(id: string, body: SaveDashboardBody) {
  return api<ReportDetail>(`/reports/${id}/document`, { method: 'PUT', body });
}

/** Удаление отчёта (с синхронным снятием привязок шаблона в типах проектов). */
export function deleteReport(id: string) {
  return api<void>(`/reports/${id}`, { method: 'DELETE' });
}

/** Где закреплён шаблон отчёта (типы проектов — для предупреждения перед удалением). */
export function fetchReportUsage(id: string, signal?: AbortSignal) {
  return api<ReportUsageResponse>(`/reports/${id}/usage`, { signal });
}

/** Создание папки отчётов. */
export function createReportFolder(body: CreateReportFolderBody) {
  return api<ReportFolder>('/reports/folders', { method: 'POST', body });
}

/** Переименование / перенос папки отчётов. */
export function updateReportFolder(id: string, body: UpdateReportFolderBody) {
  return api<ReportFolder>(`/reports/folders/${id}`, { method: 'PATCH', body });
}

/** Удаление папки (отчёты и подпапки переносятся на уровень выше). */
export function deleteReportFolder(id: string) {
  return api<void>(`/reports/folders/${id}`, { method: 'DELETE' });
}

/** Чтение правил доступа отчёта (`report_shares`). */
export function fetchReportShares(id: string, signal?: AbortSignal) {
  return api<{ rules: ReportShareRule[] }>(`/reports/${id}/shares`, { signal });
}

/** Обновление правил доступа отчёта (`report_shares`). */
export function updateReportShares(id: string, body: UpdateReportSharesBody) {
  return api<{ rules: ReportShareRule[] }>(`/reports/${id}/shares`, { method: 'PUT', body });
}

/** Добавить / убрать отчёт в «Избранное». */
export function toggleReportFavorite(id: string, nextFavorite: boolean) {
  return api<void>(`/reports/${id}/favorite`, {
    method: nextFavorite ? 'POST' : 'DELETE',
    ...(nextFavorite ? { body: {} } : {}),
  });
}

/** Схема доступных сущностей, атрибутов `cf.*`, показателей `ind.*` и реестров конструктора. */
export function fetchBuilderSchema(signal?: AbortSignal) {
  return api<BiBuilderSchemaResponse>('/reports/builder/schema', { signal });
}

/** Каталог источников и метрик BI. */
export function fetchReportSources(signal?: AbortSignal) {
  return api<DashboardSourcesResponse>('/home/sources', { signal });
}

/** Выполнение BI-запроса виджета внутри отчёта. */
export function queryReportWidget(reportId: string, body: WidgetQueryBody, signal?: AbortSignal) {
  return api<WidgetQueryResult>(`/reports/${reportId}/widgets/query`, {
    method: 'POST',
    body,
    signal,
  });
}

/** Drill-down («Показать записи») для виджета отчёта. */
export function drilldownReportWidget(
  reportId: string,
  body: DrilldownQueryBody,
  signal?: AbortSignal,
) {
  return api<DrilldownResponse>(`/reports/${reportId}/widgets/drilldown`, {
    method: 'POST',
    body,
    signal,
  });
}

/** Загрузка изображения для медиа-виджета отчёта. */
export async function uploadReportMedia(
  reportId: string,
  file: File,
): Promise<{ fileId: string; url: string }> {
  const form = new FormData();
  form.append('size', String(file.size));
  form.append('file', file);
  return apiUpload<{ fileId: string; url: string }>(`/reports/${reportId}/media`, form);
}

/**
 * Серверная выгрузка отчёта (или одного виджета) в Excel `.xlsx`.
 * Привязана к эпохе сессии и `AbortController`: при смене/выходе из сессии
 * запрос отменяется и скачивание файла не инициируется.
 */
export function exportReportXlsx(
  reportId: string,
  title: string,
  body: ExportReportBody = {},
): Promise<'done' | 'aborted'> {
  const fallbackName = `${title.replace(/[^\p{L}\p{N}_-]+/gu, '_') || 'report'}.xlsx`;
  return downloadSessionApiBlob(`/reports/${reportId}/export.xlsx`, body, fallbackName);
}
