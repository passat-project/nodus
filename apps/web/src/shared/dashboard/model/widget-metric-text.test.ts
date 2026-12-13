import { describe, expect, it } from 'vitest';
import {
  getDashboardWidgets,
  normalizeDashboardDocument,
  ui,
  type DashboardDocument,
  type DashboardWidget,
} from '@nodus/contracts';

import {
  normalizeDashboardTexts,
  subtitleAfterMetricChange,
  titleAfterMetricChange,
} from './widget-metric-text.js';

const layout = { x: 0, y: 0, w: 6, h: 7 };

function leaderboard(
  overrides: Partial<Extract<DashboardWidget, { kind: 'leaderboard' }>> = {},
): Extract<DashboardWidget, { kind: 'leaderboard' }> {
  return {
    id: 'w-top',
    kind: 'leaderboard' as const,
    title: ui.home.dashboard.templates.leaderboard.title,
    subtitle: ui.home.dashboard.templates.leaderboard.subtitle,
    layout,
    source: 'tasks' as const,
    metric: 'projects_top_tasks' as const,
    period: 'inherit' as const,
    limit: 6,
    tone: 'chart-3' as const,
    ...overrides,
  };
}

function kpi(
  overrides: Partial<Extract<DashboardWidget, { kind: 'kpi' }>> = {},
): Extract<DashboardWidget, { kind: 'kpi' }> {
  return {
    id: 'kpi-projects-active',
    kind: 'kpi',
    title: 'Активные проекты',
    subtitle: 'Доступные вам договоры и темы',
    layout,
    source: 'projects',
    metric: 'projects_active',
    period: 'inherit',
    tone: 'chart-2',
    icon: 'folder',
    ...overrides,
  };
}

function doc(...widgets: DashboardWidget[]): DashboardDocument {
  return { schemaVersion: 1, defaults: { period: '30d' }, widgets };
}

describe('тексты BI-виджета при смене показателя (#1231)', () => {
  it('чинит сохранённый рейтинг: чужой заголовок и подпись заменяются на текущий показатель', () => {
    const fixed = normalizeDashboardTexts(doc(leaderboard()));
    const widget = getDashboardWidgets(fixed)[0] as Extract<
      DashboardWidget,
      { kind: 'leaderboard' }
    >;

    expect(widget.title).toBe(ui.home.dashboard.metrics.projects_top_tasks);
    expect(widget.subtitle).toBe(ui.home.dashboard.metricSubtitles.projects_top_tasks);
  });

  it('чинит старую подпись, сохранённую в прежней раскладке', () => {
    const legacy = leaderboard({ subtitle: 'Списаны трудовые затраты за период' });
    const widget = getDashboardWidgets(normalizeDashboardTexts(doc(legacy)))[0]!;

    expect(widget.subtitle).toBe(ui.home.dashboard.metricSubtitles.projects_top_tasks);
  });

  it('чинит подпись пресета после смены показателя и не трогает неизменённый пресет', () => {
    const changedPreset = kpi({ metric: 'projects_completed' });
    const fixed = getDashboardWidgets(normalizeDashboardTexts(doc(changedPreset)))[0]!;
    expect(fixed.title).toBe(ui.home.dashboard.metrics.projects_completed);
    expect(fixed.subtitle).toBe(ui.home.dashboard.metricSubtitles.projects_completed);

    // У пресета с тем же показателем «Активные проекты» — авторский заголовок.
    const customPreset = kpi({
      id: 'kpi-employees',
      title: 'Активные проекты',
      metric: 'employees_active',
    });
    expect(normalizeDashboardTexts(doc(customPreset))).toEqual(
      normalizeDashboardDocument(doc(customPreset)),
    );
  });

  it('при смене показателя обновляет системную подпись стартовой раскладки', () => {
    const preset = kpi();

    expect(titleAfterMetricChange(preset, 'projects_completed')).toBe(
      ui.home.dashboard.metrics.projects_completed,
    );
    expect(subtitleAfterMetricChange(preset, 'projects_completed')).toBe(
      ui.home.dashboard.metricSubtitles.projects_completed,
    );
  });

  it('не трогает корректный заголовок и пользовательскую подпись', () => {
    const correct = leaderboard({
      title: ui.home.dashboard.metrics.projects_top_tasks,
      subtitle: ui.home.dashboard.metricSubtitles.projects_top_tasks,
    });
    const custom = leaderboard({ title: 'Мой рейтинг', subtitle: 'Только для отдела' });

    expect(normalizeDashboardTexts(doc(correct))).toEqual(normalizeDashboardDocument(doc(correct)));
    expect(normalizeDashboardTexts(doc(custom))).toEqual(normalizeDashboardDocument(doc(custom)));
  });

  it('при смене показателя обновляет шаблонный заголовок и подпись', () => {
    const template = leaderboard({
      metric: 'labor_by_user',
      title: ui.home.dashboard.templates.leaderboard.title,
      subtitle: ui.home.dashboard.templates.leaderboard.subtitle,
    });

    expect(titleAfterMetricChange(template, 'projects_top_tasks')).toBe(
      ui.home.dashboard.metrics.projects_top_tasks,
    );
    expect(subtitleAfterMetricChange(template, 'projects_top_tasks')).toBe(
      ui.home.dashboard.metricSubtitles.projects_top_tasks,
    );
  });

  it('сохраняет пользовательский заголовок и подпись, а пустую подпись не заполняет', () => {
    const custom = leaderboard({ title: 'Мой рейтинг', subtitle: 'Моя подпись' });
    const emptySubtitle = leaderboard({ subtitle: undefined });

    expect(titleAfterMetricChange(custom, 'projects_top_hours')).toBe('Мой рейтинг');
    expect(subtitleAfterMetricChange(custom, 'projects_top_hours')).toBe('Моя подпись');
    expect(subtitleAfterMetricChange(emptySubtitle, 'projects_top_hours')).toBeUndefined();
  });
});
