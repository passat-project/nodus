import { createHash, randomUUID } from 'node:crypto';
import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { Redis } from 'ioredis';
import {
  DASHBOARD_METRIC_CATALOG,
  ErrorCode,
  type AuthUser,
  type BiBuilderEntitySchemaMeta,
  type BiBuilderRegistryOption,
  type BiBuilderSchemaResponse,
  type DashboardSourceKind,
  type DashboardSourcesResponse,
  type DrilldownQueryBody,
  type DrilldownResponse,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';

import { DomainException } from '../errors/domain-exception.js';
import { DashboardSourceRegistry } from '../ports/dashboard-source.registry.js';
import { runRedisCommand } from '../redis/redis-command.js';
import { duplicateRedisClient } from '../redis/redis-connection.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import { entityToSourceKind, resolveQuerySource } from './dashboard-source-routing.js';

export { entityToSourceKind, resolveQuerySource };

const CACHE_TTL_MS = 10_000;
const CACHE_MAX_ENTRIES = 400;

/** Канал Redis Pub/Sub для межпроцессной инвалидации кэша BI-виджетов на всех репликах API. */
export const DASHBOARD_WIDGET_CACHE_INVALIDATE_CHANNEL = 'nodus:dashboard-widget-cache:invalidate';

/**
 * Общий движок вычисления BI-виджетов Главной и раздела «Отчёты» (#1201, #1466, ADR-0058):
 * - маршрутизирует запросы в доменные `DashboardSourceProvider` через `DashboardSourceRegistry`;
 * - проверяет доступность модуля (`provider.isAvailable()`, I10) ДО чтения кэша и не кэширует `module_disabled`;
 * - синхронизирует сброс кэша между репликами API через Redis Pub/Sub;
 * - изолирует таймауты (`57014`) на уровне одного виджета и предоставляет живой `drillDown` поверх RLS.
 */
@Injectable()
export class DashboardQueryEngineService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DashboardQueryEngineService.name);
  private readonly instanceId = randomUUID();
  private subClient: Redis | null = null;
  private destroyed = false;
  private hasConnectedOnce = false;

  private widgetEpoch = 0;
  /** Per-source счётчик эпох: не даёт `inFlight`-запросу записать устаревший снимок после частичного сброса. */
  private readonly sourceEpochs = new Map<DashboardSourceKind, number>();
  private readonly widgetCache = new Map<string, { value: WidgetQueryResult; expiresAt: number }>();
  private readonly widgetInFlight = new Map<string, Promise<WidgetQueryResult>>();

  constructor(
    private readonly registry: DashboardSourceRegistry,
    @Optional() @Inject(REDIS_CLIENT) private readonly redis?: Redis,
  ) {}

  /** Подписывается на межнодовый канал сброса кэша виджетов без блокировки старта. */
  onModuleInit(): void {
    if (this.destroyed || !this.redis || typeof this.redis.duplicate !== 'function') return;
    try {
      const sub = duplicateRedisClient(this.redis, 'api:dashboard-cache-sub');
      this.subClient = sub;
      sub.on('message', (channel: string, raw: string) => {
        if (channel !== DASHBOARD_WIDGET_CACHE_INVALIDATE_CHANNEL) return;
        this.handlePubSubMessage(raw);
      });
      sub.on('ready', () => {
        if (this.destroyed) return;
        if (this.hasConnectedOnce) {
          this.invalidateWidgetCacheLocal();
        }
        this.hasConnectedOnce = true;
        void this.subscribeChannel(sub);
      });
      if (sub.status === 'ready' || sub.status === undefined) {
        this.hasConnectedOnce = true;
        void this.subscribeChannel(sub);
      }
    } catch (error) {
      this.logger.warn(
        `Не удалось инициализировать Redis Pub/Sub для dashboard-cache: ${error instanceof Error ? error.message : String(error)}`,
      );
      this.cleanupSubClient();
    }
  }

  /** Корректно закрывает подписку Redis при остановке приложения. */
  onModuleDestroy(): void {
    this.destroyed = true;
    this.cleanupSubClient();
  }

  /** Сброс кэша виджетов целиком или для конкретного `sourceKind` + рассылка другим репликам. */
  invalidateWidgetCache(
    sourceKind?: DashboardSourceKind,
    opts: { localOnly?: boolean } = {},
  ): void {
    this.invalidateWidgetCacheLocal(sourceKind);
    if (opts.localOnly || !this.redis || typeof this.redis.publish !== 'function') return;
    const payload = JSON.stringify({ senderId: this.instanceId, sourceKind: sourceKind ?? null });
    void runRedisCommand(this.redis, () =>
      this.redis!.publish(DASHBOARD_WIDGET_CACHE_INVALIDATE_CHANNEL, payload),
    ).catch((error: unknown) => {
      this.logger.warn(
        `Сбой публикации инвалидации dashboard-cache в Redis: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  /** Локальный сброс кэша и singleflight без публикации в Redis. */
  private invalidateWidgetCacheLocal(sourceKind?: DashboardSourceKind): void {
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

  /** Разбирает входящее сообщение Pub/Sub и сбрасывает локальный кэш при сигнале другой реплики. */
  private handlePubSubMessage(raw: string): void {
    try {
      const parsed = JSON.parse(raw) as {
        senderId?: unknown;
        sourceKind?: DashboardSourceKind | null;
      };
      if (parsed.senderId === this.instanceId) return;
      this.invalidateWidgetCacheLocal(parsed.sourceKind ?? undefined);
    } catch {
      this.invalidateWidgetCacheLocal();
    }
  }

  private async subscribeChannel(sub: Redis): Promise<void> {
    if (this.destroyed || this.subClient !== sub) return;
    try {
      await sub.subscribe(DASHBOARD_WIDGET_CACHE_INVALIDATE_CHANNEL);
    } catch (error) {
      this.logger.warn(
        `Не удалось подписаться на канал dashboard-cache: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private cleanupSubClient(): void {
    if (!this.subClient) return;
    const sub = this.subClient;
    this.subClient = null;
    try {
      sub.removeAllListeners('message');
      sub.removeAllListeners('ready');
      sub.disconnect();
    } catch {
      // Не мешаем штатному shutdown приложения при обрыве Redis.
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

  /** Выполнение декларативного BI-запроса виджета от имени `actor` (I8, I10). */
  async queryWidget(
    query: WidgetQueryBody,
    actor: AuthUser,
    options: { bypassCache?: boolean } = {},
  ): Promise<WidgetQueryResult> {
    const sourceKind = resolveQuerySource(query);
    // Фиксируем эпохи синхронно ДО первого await, чтобы параллельная инвалидация
    // во время `provider.isAvailable()` не позволила старому запросу попасть в новую эпоху inFlight.
    const epochAtStart = this.widgetEpoch;
    const sourceEpochAtStart = this.sourceEpochs.get(sourceKind) ?? 0;
    const provider = this.registry.get(sourceKind);
    if (!provider || !(await provider.isAvailable())) {
      return {
        status: 'module_disabled',
        generatedAt: new Date().toISOString(),
        data: null,
      };
    }

    const runProvider = async (): Promise<WidgetQueryResult> => {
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

    const inflightKey = `${epochAtStart}:${sourceEpochAtStart}:${cacheKey}`;
    const inflight = this.widgetInFlight.get(inflightKey);
    if (inflight) return inflight;

    const request = runProvider()
      .then((value) => {
        const currentSourceEpoch = this.sourceEpochs.get(sourceKind) ?? 0;
        if (
          this.widgetEpoch === epochAtStart &&
          currentSourceEpoch === sourceEpochAtStart &&
          value.status !== 'timeout' &&
          value.status !== 'module_disabled'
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
