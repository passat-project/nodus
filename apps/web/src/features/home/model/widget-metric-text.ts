import {
  defaultHomeDashboardDocument,
  ui,
  type DashboardDocument,
  type DashboardMetric,
  type DashboardWidget,
} from '@nodus/contracts';

/** BI-виджеты, у которых заголовок и подпись зависят от показателя. */
export type BiWidget = Extract<DashboardWidget, { kind: 'kpi' | 'chart' | 'leaderboard' }>;

const TEMPLATE_TITLES: Record<BiWidget['kind'], string> = {
  kpi: ui.home.dashboard.templates.kpi.title,
  chart: ui.home.dashboard.templates.chart.title,
  leaderboard: ui.home.dashboard.templates.leaderboard.title,
};

const TEMPLATE_SUBTITLES: Record<BiWidget['kind'], string> = {
  kpi: ui.home.dashboard.templates.kpi.subtitle,
  chart: ui.home.dashboard.templates.chart.subtitle,
  leaderboard: ui.home.dashboard.templates.leaderboard.subtitle,
};

/** Все названия и подписи показателей: по ним узнаём автоматический текст. */
const METRIC_TITLES = new Set<string>(Object.values(ui.home.dashboard.metrics));
const METRIC_SUBTITLES = new Set<string>(Object.values(ui.home.dashboard.metricSubtitles));

/** Системные тексты стартовой раскладки — тоже «авто», а не пользовательские. */
const PRESET_WIDGETS = defaultHomeDashboardDocument().widgets.filter(isBiWidget);
const PRESET_BY_ID = new Map<string, BiWidget>(PRESET_WIDGETS.map((widget) => [widget.id, widget]));
const PRESET_TITLES = new Set<string>(PRESET_WIDGETS.map((widget) => widget.title.trim()));
const PRESET_SUBTITLES = new Set<string>(
  PRESET_WIDGETS.flatMap((widget) => (widget.subtitle ? [widget.subtitle.trim()] : [])),
);

/** Старые варианты подписи рейтинга по часам из сохранённых раскладок. */
const LEGACY_SUBTITLES = new Set<string>([
  'Списаны трудовые затраты за период',
  'Списаны трудозатраты за период',
  'Списанные трудовые затраты за период',
]);

export function isBiWidget(widget: DashboardWidget): widget is BiWidget {
  return widget.kind === 'kpi' || widget.kind === 'chart' || widget.kind === 'leaderboard';
}

export function metricTitle(metric: DashboardMetric): string {
  return ui.home.dashboard.metrics[metric];
}

export function metricSubtitle(metric: DashboardMetric): string {
  return ui.home.dashboard.metricSubtitles[metric];
}

/** Заголовок после смены показателя: пользовательский текст не трогаем. */
export function titleAfterMetricChange(widget: BiWidget, nextMetric: DashboardMetric): string {
  const title = widget.title.trim();
  const isAuto =
    title === '' ||
    title === TEMPLATE_TITLES[widget.kind] ||
    METRIC_TITLES.has(title) ||
    PRESET_TITLES.has(title);
  return isAuto ? metricTitle(nextMetric) : widget.title;
}

/** Подпись после смены показателя: пустую или пользовательскую подпись не трогаем. */
export function subtitleAfterMetricChange(
  widget: BiWidget,
  nextMetric: DashboardMetric,
): string | undefined {
  const subtitle = widget.subtitle?.trim() ?? '';
  const isAuto =
    subtitle !== '' &&
    (subtitle === TEMPLATE_SUBTITLES[widget.kind] ||
      METRIC_SUBTITLES.has(subtitle) ||
      PRESET_SUBTITLES.has(subtitle) ||
      LEGACY_SUBTITLES.has(subtitle));
  return isAuto ? metricSubtitle(nextMetric) : widget.subtitle;
}

/**
 * Чинит уже сохранённые раскладки: если заголовок или подпись BI-виджета — это
 * системный текст ДРУГОГО показателя (остался от смены метрики), заменяем их
 * на текущий показатель. Пользовательские и неизменённые пресетные тексты не
 * трогаем. Идемпотентно.
 */
export function normalizeDashboardTexts(doc: DashboardDocument): DashboardDocument {
  let changed = false;
  const widgets = doc.widgets.map((widget) => {
    if (!isBiWidget(widget)) return widget;
    const preset = PRESET_BY_ID.get(widget.id);
    const metricChangedFromPreset = preset !== undefined && preset.metric !== widget.metric;
    // Для виджета с пресетным id без смены показателя любой текст — авторский.
    const useMetricTexts = preset === undefined || metricChangedFromPreset;
    const title = widget.title.trim();
    const subtitle = widget.subtitle?.trim() ?? '';
    const presetTitle = preset?.title.trim();
    const presetSubtitle = preset?.subtitle?.trim() ?? '';
    const titleStale =
      (useMetricTexts && METRIC_TITLES.has(title) && title !== metricTitle(widget.metric)) ||
      (metricChangedFromPreset &&
        presetTitle !== undefined &&
        title === presetTitle &&
        title !== metricTitle(widget.metric));
    const subtitleStale =
      (useMetricTexts &&
        subtitle !== '' &&
        (METRIC_SUBTITLES.has(subtitle) || LEGACY_SUBTITLES.has(subtitle)) &&
        subtitle !== metricSubtitle(widget.metric)) ||
      (metricChangedFromPreset &&
        presetSubtitle !== '' &&
        subtitle === presetSubtitle &&
        subtitle !== metricSubtitle(widget.metric));
    if (!titleStale && !subtitleStale) return widget;
    changed = true;
    return {
      ...widget,
      ...(titleStale ? { title: metricTitle(widget.metric) } : {}),
      ...(subtitleStale ? { subtitle: metricSubtitle(widget.metric) } : {}),
    };
  });
  return changed ? { ...doc, widgets } : doc;
}
