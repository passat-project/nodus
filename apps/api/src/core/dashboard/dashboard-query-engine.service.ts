import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  DASHBOARD_METRIC_CATALOG,
  ErrorCode,
  type AuthUser,
  type BiBuilderEntitySchemaMeta,
  type BiBuilderRegistryOption,
  type BiBuilderSchemaResponse,
  type BiEntity,
  type DashboardSourceKind,
  type DashboardSourcesResponse,
  type DrilldownQueryBody,
  type DrilldownResponse,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';

import { DomainException } from '../errors/domain-exception.js';
import { DashboardSourceRegistry } from '../ports/dashboard-source.registry.js';

const CACHE_TTL_MS = 10_000;
const CACHE_MAX_ENTRIES = 400;

/** Маппинг сущности No-Code BI-конструктора в домен-источник провайдера. */
export function entityToSourceKind(entity: BiEntity): DashboardSourceKind {
  switch (entity) {
    case 'tasks':
    case 'time_entries':
      return 'tasks';
    case 'projects':
    case 'folders':
      return 'projects';
    case 'registry_rows':
      return 'registries';
    case 'letters':
      return 'correspondence';
    case 'transitions':
      return 'workflows';
    case 'users':
      return 'directory';
    case 'absences':
      return 'absences';
    case 'counterparties':
      return 'crm';
    case 'files':
      return 'files';
    case 'kb_pages':
      return 'kb';
  }
}

/** Определяет домен-источник по виду запроса виджета (`preset` или `builder`). */
export function resolveQuerySource(query: WidgetQueryBody): DashboardSourceKind {
  switch (query.kind) {
    case 'news_feed':
      return 'chat';
    case 'absences_today':
      return 'absences';
    case 'birthdays':
      return 'directory';
    case 'calendar_today':
      return 'calendar';
    case 'pivot':
    case 'table':
      return entityToSourceKind(query.builderQuery.entity);
    case 'kpi':
    case 'chart':
    case 'leaderboard':
      return query.builderQuery ? entityToSourceKind(query.builderQuery.entity) : query.source;
  }
}

/**
 * Общий движок вычисления BI-виджетов Главной и раздела «Отчёты» (#1201, #1466, ADR-0058):
 * - маршрутизирует запросы в доменные `DashboardSourceProvider` через `DashboardSourceRegistry`;
 * - поддерживает per-actor 10-секундный кэш со singleflight и эпохой инвалидации;
 * - изолирует таймауты (`57014`) на уровне одного виджета, не роняя весь отчёт;
 * - предоставляет `getSources`, `getBuilderSchema` и живой `drillDown` поверх RLS.
 */
@Injectable()
export class DashboardQueryEngineService {
  private widgetEpoch = 0;
  /** Per-source счётчик эпох: не даёт `inFlight`-запросу записать устаревший снимок после частичного сброса. */
  private readonly sourceEpochs = new Map<DashboardSourceKind, number>();
  private readonly widgetCache = new Map<string, { value: WidgetQueryResult; expiresAt: number }>();
  private readonly widgetInFlight = new Map<string, Promise<WidgetQueryResult>>();

  constructor(private readonly registry: DashboardSourceRegistry) {}

  /** Сброс кэша виджетов целиком или только для конкретного `sourceKind` (не вымывает BI-агрегаты). */
  invalidateWidgetCache(sourceKind?: DashboardSourceKind): void {
    if (!sourceKind) {
      this.widgetEpoch += 1;
      this.sourceEpochs.clear();
      this.widgetCache.clear();
      this.widgetInFlight.clear();
      return;
    }
    this.sourceEpochs.set(sourceKind, (this.sourceEpochs.get(sourceKind) ?? 0) + 1);
    const prefix = `${sourceKind}:`;
    for (const key of this.widgetCache.keys()) {
      if (key.startsWith(prefix)) this.widgetCache.delete(key);
    }
    for (const key of this.widgetInFlight.keys()) {
      if (key.includes(`:${prefix}`)) this.widgetInFlight.delete(key);
    }
  }

  /** Каталог доступных BI-источников, готовых метрик и открытых каналов новостей. */
  async getSources(actor: AuthUser): Promise<DashboardSourcesResponse> {
    const providers = this.registry.all();
    const checks = await Promise.all(
      providers.map(async (provider) => ({
        kind: provider.dashboardSourceKind,
        enabled: await provider.isAvailable(),
      })),
    );
    const enabledSources = checks.filter((c) => c.enabled).map((c) => c.kind);
    const enabledSet = new Set<DashboardSourceKind>(enabledSources);
    const chatProvider = this.registry.get('chat');
    const openChannels =
      chatProvider && enabledSet.has('chat') && chatProvider.listOpenChannels
        ? await chatProvider.listOpenChannels(actor)
        : [];
    return {
      enabledSources,
      metrics: DASHBOARD_METRIC_CATALOG.filter((m) => {
        if (!enabledSet.has(m.source)) return false;
        if (
          (m.metric === 'projects_top_tasks' || m.metric === 'projects_top_hours') &&
          !enabledSet.has('projects')
        ) {
          return false;
        }
        return true;
      }),
      openChannels,
    };
  }

  /** Метаданные сущностей и доступных полей для No-Code BI-конструктора. */
  async getBuilderSchema(actor: AuthUser): Promise<BiBuilderSchemaResponse> {
    const providers = this.registry.all();
    const [parts, registryParts] = await Promise.all([
      Promise.all(
        providers.map(async (provider): Promise<BiBuilderEntitySchemaMeta[]> => {
          if (!(await provider.isAvailable())) return [];
          if (!provider.describeSchema) return [];
          return provider.describeSchema(actor);
        }),
      ),
      Promise.all(
        providers.map(async (provider): Promise<BiBuilderRegistryOption[]> => {
          if (!(await provider.isAvailable())) return [];
          if (!provider.describeRegistries) return [];
          return provider.describeRegistries(actor);
        }),
      ),
    ]);
    return { entities: parts.flat(), registries: registryParts.flat() };
  }

  /** Выполнение декларативного BI-запроса виджета от имени `actor` (I8). */
  async queryWidget(
    query: WidgetQueryBody,
    actor: AuthUser,
    options: { bypassCache?: boolean } = {},
  ): Promise<WidgetQueryResult> {
    const sourceKind = resolveQuerySource(query);
    const provider = this.registry.get(sourceKind);
    if (!provider) {
      return {
        status: 'module_disabled',
        generatedAt: new Date().toISOString(),
        data: null,
      };
    }

    const runProvider = async (): Promise<WidgetQueryResult> => {
      if (!(await provider.isAvailable())) {
        return {
          status: 'module_disabled',
          generatedAt: new Date().toISOString(),
          data: null,
        };
      }
      try {
        const isBuilder =
          query.kind === 'pivot' ||
          query.kind === 'table' ||
          ('builderQuery' in query && query.builderQuery !== undefined);
        if (isBuilder && provider.executeBuilderQuery) {
          return await provider.executeBuilderQuery(query, actor);
        }
        return await provider.execute(query, actor);
      } catch (error) {
        if (error instanceof DomainException && error.code === ErrorCode.REPORT_QUERY_TIMEOUT) {
          return {
            status: 'timeout',
            generatedAt: new Date().toISOString(),
            data: null,
          };
        }
        throw error;
      }
    };

    if (options.bypassCache) {
      return runProvider();
    }

    const sortedPerms = [...actor.permissions].sort().join(',');
    // Хэшируем query через SHA-256, чтобы длинные запросы не раздували RAM строками ключей Map (AppSec #1466).
    const queryHash = createHash('sha256').update(JSON.stringify(query)).digest('hex');
    const cacheKey = `${sourceKind}:${actor.id}:${sortedPerms}:${queryHash}`;
    const now = Date.now();
    const cached = this.widgetCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }

    const epochAtStart = this.widgetEpoch;
    const sourceEpochAtStart = this.sourceEpochs.get(sourceKind) ?? 0;
    const inflightKey = `${epochAtStart}:${sourceEpochAtStart}:${cacheKey}`;
    const inflight = this.widgetInFlight.get(inflightKey);
    if (inflight) return inflight;

    const request = runProvider()
      .then((value) => {
        const currentSourceEpoch = this.sourceEpochs.get(sourceKind) ?? 0;
        if (
          this.widgetEpoch === epochAtStart &&
          currentSourceEpoch === sourceEpochAtStart &&
          value.status !== 'timeout'
        ) {
          if (this.widgetCache.size >= CACHE_MAX_ENTRIES) {
            const oldest = this.widgetCache.keys().next().value;
            if (oldest !== undefined) this.widgetCache.delete(oldest);
          }
          this.widgetCache.set(cacheKey, { value, expiresAt: Date.now() + CACHE_TTL_MS });
        }
        return value;
      })
      .finally(() => {
        if (this.widgetInFlight.get(inflightKey) === request) {
          this.widgetInFlight.delete(inflightKey);
        }
      });
    this.widgetInFlight.set(inflightKey, request);
    return request;
  }

  /** Выполнение живого drill-down («Показать записи») строго поверх RLS `actor` без кэша. */
  async drillDownWidget(body: DrilldownQueryBody, actor: AuthUser): Promise<DrilldownResponse> {
    const sourceKind = resolveQuerySource(body.query);
    const provider = this.registry.get(sourceKind);
    if (!provider || !(await provider.isAvailable()) || !provider.drillDown) {
      return { title: 'Записи', items: [], total: 0 };
    }
    return provider.drillDown(body, actor);
  }
}
