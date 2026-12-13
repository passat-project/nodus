import type { WidgetQueryBody, WidgetQueryResult } from '@nodus/contracts';

import {
  buildMockAbsencesTodayResult,
  buildMockBirthdaysResult,
  buildMockNewsFeedResult,
  buildMockPivotResult,
  buildMockTableResult,
} from './bi-mock-builder.js';
import {
  buildMockChartResult,
  buildMockKpiResult,
  buildMockLeaderboardResult,
} from './bi-mock-presets.js';

export { buildMockBuilderSchema, buildMockDrilldown } from './bi-mock-drilldown.js';

/** Детерминированный множитель масштаба для рамки `project`/`portfolio` в моках. */
function scopeScale(query: WidgetQueryBody): number {
  if (!('scopeContext' in query) || !query.scopeContext) return 1;
  if (query.scopeContext.kind === 'project') {
    const hash = query.scopeContext.projectId.charCodeAt(query.scopeContext.projectId.length - 1);
    return 0.28 + (hash % 5) * 0.06;
  }
  if (query.scopeContext.kind === 'portfolio') {
    return query.scopeContext.portfolioId ? 0.52 : 1;
  }
  return 1;
}

/** Главный диспетчер вычисления реалистичного BI-результата виджета для MSW мок-мира (Главная и Отчёты). */
export function buildMockWidgetResult(query: WidgetQueryBody): WidgetQueryResult {
  const generatedAt = new Date().toISOString();
  const scale = scopeScale(query);

  if (query.kind === 'calendar_today')
    return { status: 'module_disabled', generatedAt, data: null };
  if (query.kind === 'birthdays') {
    return buildMockBirthdaysResult(query, generatedAt);
  }
  if (query.kind === 'absences_today') {
    return buildMockAbsencesTodayResult(query, generatedAt);
  }
  if (query.kind === 'news_feed') {
    return buildMockNewsFeedResult(query, generatedAt);
  }
  if (query.kind === 'pivot') {
    return buildMockPivotResult(scale, generatedAt);
  }
  if (query.kind === 'table') {
    return buildMockTableResult(query, scale, generatedAt);
  }
  if (query.kind === 'kpi') {
    return buildMockKpiResult(query, scale, generatedAt);
  }
  if (query.kind === 'leaderboard') {
    return buildMockLeaderboardResult(query, scale, generatedAt);
  }

  return buildMockChartResult(query, scale, generatedAt);
}
