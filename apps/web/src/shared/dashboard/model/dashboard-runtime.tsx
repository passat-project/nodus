import { createContext, useContext, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import type {
  BiBuilderSchemaResponse,
  DashboardCrossFilters,
  DashboardCustomRange,
  DashboardFilterDimension,
  DashboardPeriod,
  DashboardScopeContext,
  DashboardSourcesResponse,
  DashboardWidget,
  DrilldownQueryBody,
  DrilldownRecord,
  DrilldownResponse,
  WidgetQueryBody,
  WidgetQueryResult,
} from '@nodus/contracts';

import { homeKeys } from '../../api/home-keys.js';
import { isLiveLaborWidget } from './use-dashboard-live-sync.js';

/** Запрос на открытие выдвижной панели Drill-down («Показать записи»). */
export interface DrilldownRequest {
  readonly widget: DashboardWidget;
  readonly query: WidgetQueryBody;
  readonly title: string;
  readonly bucketKey?: string;
  readonly seriesKey?: string;
  readonly dimension?: DashboardFilterDimension;
}

/**
 * Контекст исполнения полотна дашборда (I6, #1466):
 * отвязывает общий движок `shared/dashboard` от конкретных API Главной (`/home/*`)
 * и раздела «Отчёты» (`/reports/:id/*`).
 */
export interface DashboardRuntimeContextValue {
  /** Уникальный префикс ключей TanStack Query (`home` или `report:<id>`). */
  readonly queryPrefix: string;
  /** Выполнение BI-запроса одного виджета. */
  readonly queryWidget: (body: WidgetQueryBody, signal?: AbortSignal) => Promise<WidgetQueryResult>;
  /** Выполнение Drill-down запроса («Показать записи»). */
  readonly drilldownWidget?: (
    body: DrilldownQueryBody,
    signal?: AbortSignal,
  ) => Promise<DrilldownResponse>;
  /** Загрузка изображения для медиа-виджета (в хранилище портала). */
  readonly uploadMedia?: (file: File) => Promise<{ fileId: string; url: string }>;
  /** Серверная выгрузка одного виджета или всего отчёта в Excel (`.xlsx`) с учётом периода и фильтров. */
  readonly exportXlsx?: (options?: {
    widgetId?: string;
    period?: DashboardPeriod;
    customRange?: DashboardCustomRange;
    filters?: DashboardCrossFilters;
  }) => Promise<void>;
  /** Приостановка BI-запросов виджетов (например, пока грузится список проектов для шаблонного превью). */
  readonly queriesEnabled?: boolean;
  /** Каталог доступных источников, метрик и открытых каналов. */
  readonly sources?: DashboardSourcesResponse;
  /** Схема сущностей, полей (`cf.*`, `ind.*`, `ancestor.*`) и реестров конструктора. */
  readonly builderSchema?: BiBuilderSchemaResponse;
  /** Принудительная рамка контекста полотна (компания / проект / портфель). */
  readonly scopeContext?: DashboardScopeContext;
  /** Произвольный диапазон дат при `period === 'custom'`. */
  readonly customRange?: DashboardCustomRange;
  /** Текущие значения глобальных фильтров шапки. */
  readonly globalFilterValues?: DashboardCrossFilters;
  /** Колбэк открытия панели Drill-down. */
  readonly onOpenDrilldown?: (req: DrilldownRequest) => void;
  /** Колбэк открытия карточки сущности (возвращает `true`, если обработан; `false` → fallback на `route`). */
  readonly onOpenEntityCard?: (
    entityKind: DrilldownRecord['entityKind'],
    id: string,
    route?: string,
  ) => boolean | void;
  /** Разрешать ли корпоративные виджеты (новости, дни рождения, отсутствия) в каталоге. */
  readonly allowCompanyWidgets?: boolean;
  /** Карта предпросмотра загруженных медиафайлов (для моков/мгновенного отображения). */
  readonly resolveFileUrl?: (fileId: string) => string;
}

const DashboardRuntimeContext = createContext<DashboardRuntimeContextValue | null>(null);

/** Провайдер контекста исполнения полотна дашборда. */
export function DashboardRuntimeProvider({
  value,
  children,
}: {
  value: DashboardRuntimeContextValue;
  children: ReactNode;
}) {
  return (
    <DashboardRuntimeContext.Provider value={value}>{children}</DashboardRuntimeContext.Provider>
  );
}

/** Возвращает активный контекст исполнения полотна. */
export function useDashboardRuntime(): DashboardRuntimeContextValue {
  const ctx = useContext(DashboardRuntimeContext);
  if (!ctx) {
    throw new Error('useDashboardRuntime должен вызываться внутри DashboardRuntimeProvider');
  }
  return ctx;
}

/** Собирает декларативный BI-запрос одного виджета (null — статический виджет без запроса). */
export function buildWidgetQuery(
  widget: DashboardWidget,
  globalPeriod: DashboardPeriod,
  filters?: DashboardCrossFilters,
  scopeContext?: DashboardScopeContext,
  customRange?: DashboardCustomRange,
): WidgetQueryBody | null {
  const activeFilters =
    filters && Object.values(filters).some((v) => v !== undefined) ? filters : undefined;
  const effectivePeriod =
    'period' in widget && widget.period !== 'inherit' ? widget.period : globalPeriod;
  const effectiveCustomRange = effectivePeriod === 'custom' ? customRange : undefined;

  const common = {
    period: effectivePeriod,
    ...(effectiveCustomRange ? { customRange: effectiveCustomRange } : {}),
    ...(activeFilters ? { filters: activeFilters } : {}),
    ...(scopeContext ? { scopeContext } : {}),
  };

  switch (widget.kind) {
    case 'kpi':
      // Визуальный флаг `showSparkline` не передаём в запрос, пока сервер не отдаёт sparkline (#2065):
      // иначе одинаковые KPI на одном полотне («Сегодня» и «За период: Сегодня») не делят кэш.
      return {
        kind: 'kpi',
        source: widget.source,
        metric: widget.metric,
        ...(widget.dataMode === 'builder' && widget.builderQuery
          ? { builderQuery: widget.builderQuery }
          : {}),
        ...common,
      };
    case 'chart':
      return {
        kind: 'chart',
        source: widget.source,
        metric: widget.metric,
        ...(widget.dataMode === 'builder' && widget.builderQuery
          ? { builderQuery: widget.builderQuery }
          : {}),
        ...(widget.cumulative ? { cumulative: true } : {}),
        ...common,
      };
    case 'leaderboard':
      return {
        kind: 'leaderboard',
        source: widget.source,
        metric: widget.metric,
        ...(widget.dataMode === 'builder' && widget.builderQuery
          ? { builderQuery: widget.builderQuery }
          : {}),
        limit: widget.limit,
        ...common,
      };
    case 'pivot':
      return {
        kind: 'pivot',
        builderQuery: widget.builderQuery,
        ...common,
      };
    case 'table':
      return {
        kind: 'table',
        builderQuery: widget.builderQuery,
        limit: widget.limit,
        ...common,
      };
    case 'news_feed':
      return {
        kind: 'news_feed',
        channelId: widget.channelId,
        limit: widget.limit,
      };
    case 'absences_today':
      return {
        kind: 'absences_today',
        showUpcoming: widget.showUpcoming,
        limit: widget.limit,
        ...(scopeContext ? { scopeContext } : {}),
      };
    case 'calendar_today':
      return { kind: 'calendar_today', showResourceBookings: widget.showResourceBookings };
    case 'birthdays':
      return {
        kind: 'birthdays',
        daysAhead: widget.daysAhead,
        limit: widget.limit,
      };
    case 'banner':
    case 'markdown':
    case 'media':
      return null;
  }
}

/** Канонический ключ запроса для дедупликации одинаковых BI-виджетов. */
export function canonicalWidgetQueryKey(query: WidgetQueryBody): string {
  const entries = Object.entries(query).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(entries);
}

/** Выполняет BI-запрос виджета через активный `DashboardRuntimeContext`. */
export function useDashboardWidgetQuery(
  widget: DashboardWidget,
  globalPeriod: DashboardPeriod,
  filters?: DashboardCrossFilters,
) {
  const runtime = useDashboardRuntime();
  const body = buildWidgetQuery(
    widget,
    globalPeriod,
    filters,
    runtime.scopeContext,
    runtime.customRange,
  );
  const key = body ? canonicalWidgetQueryKey(body) : 'static';
  const scopeKey = runtime.scopeContext ? JSON.stringify(runtime.scopeContext) : 'company';
  const isLiveLabor = isLiveLaborWidget(widget);

  const query = useQuery({
    // Сигнал календаря должен обновить только расписание, не все графики Главной.
    queryKey:
      runtime.queryPrefix === 'home' && body?.kind === 'calendar_today'
        ? homeKeys.widgetQuery(key)
        : (['dashboard-widget', runtime.queryPrefix, scopeKey, key] as const),
    queryFn: ({ signal }) => runtime.queryWidget(body!, signal),
    enabled: body !== null && runtime.queriesEnabled !== false,
    meta: { isLiveLabor },
    // Сохраняем предыдущие данные только внутри той же рамки и отчёта (без подмены цифр чужого проекта, I8).
    placeholderData: (prev, prevQuery) =>
      prevQuery &&
      prevQuery.queryKey[1] === runtime.queryPrefix &&
      prevQuery.queryKey[2] === scopeKey
        ? prev
        : undefined,
    staleTime: 60_000,
  });

  return { query, body };
}
