import {
  ui,
  type CreateReportBody,
  type ReportSummary,
  type ReportTreeResponse,
} from '@nodus/contracts';

/** Маршруты вкладок рабочего пространства раздела «Отчёты». */
export const REPORT_SECTION_PATH: Record<'shared' | 'personal' | 'templates', string> = {
  shared: '/reports/shared',
  personal: '/reports/my',
  templates: '/reports/templates',
};

/** Объединяет собственные отчёты, «Поделились со мной» и избранные без дубликатов. */
export function collectReportTreeItems(tree: ReportTreeResponse | undefined): ReportSummary[] {
  const map = new Map<string, ReportSummary>();
  for (const item of [
    ...(tree?.reports ?? []),
    ...(tree?.sharedWithMe ?? []),
    ...(tree?.favorites ?? []),
  ]) {
    if (!map.has(item.id)) map.set(item.id, item);
  }
  return [...map.values()];
}

/**
 * Формирует название копии отчёта или шаблона с учётом лимита схемы (120 символов),
 * аккуратно обрезая базовое название перед суффиксом `(копия)`.
 */
export function buildCopyReportTitle(baseTitle: string, suffix: string, maxLength = 120): string {
  const trimmed = baseTitle.trim();
  const tail = ` ${suffix}`;
  if (trimmed.length + tail.length <= maxLength) return `${trimmed}${tail}`;
  const budget = Math.max(1, maxLength - tail.length);
  return `${trimmed.slice(0, budget).trimEnd()}${tail}`;
}

/** Собирает тело запроса дублирования отчёта с безопасным `folderId` и обрезкой названия до 120 символов. */
export function buildDuplicateReportBody(
  target: ReportSummary,
  targetSection: 'shared' | 'personal' | 'templates',
): CreateReportBody {
  return {
    title: buildCopyReportTitle(target.title, ui.reports.labels.copySuffix),
    description: target.description ?? undefined,
    section: targetSection,
    scopeKind: target.scopeKind,
    icon: target.icon,
    folderId: targetSection === target.section && !target.sharedWithMe ? target.folderId : null,
    sourceReportId: target.id,
    visibleToAll: targetSection === 'shared',
  };
}
