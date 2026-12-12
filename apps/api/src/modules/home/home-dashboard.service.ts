import { Injectable } from '@nestjs/common';
import {
  DASHBOARD_METRIC_CATALOG,
  ErrorCode,
  HOME_EVENTS,
  dashboardDocumentSchema,
  defaultHomeDashboardDocument,
  normalizeDashboardDocument,
  type AuthUser,
  type BiEntity,
  type DashboardResponse,
  type DashboardScope,
  type DashboardSourceKind,
  type DashboardSourcesResponse,
  type SaveDashboardBody,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import { DashboardSourceRegistry } from '../../core/ports/dashboard-source.registry.js';
import { HomeDashboardRepository, type DashboardRow } from './home-dashboard.repository.js';

const HOME_SCOPE: DashboardScope = 'home';
const HOME_SCOPE_ID = 'default';

/**
 * Сервис корпоративного сайта-дашборда Главной (#1201, эпик #40, ADR-0058):
 * чтение и сохранение версионированной раскладки с оптимистичной блокировкой
 * (`expectedRevision` → `409 HOME_DASHBOARD_REVISION_CONFLICT`), сброс к
 * системному пресету, метаданные источников и выполнение декларативных
 * BI-запросов виджетов через `DashboardSourceRegistry`.
 */
@Injectable()
export class HomeDashboardService {
  constructor(
    private readonly repo: HomeDashboardRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly registry: DashboardSourceRegistry,
  ) {}

  /** Текущая Главная компании (если не сохранялась — системный пресет с `revision: 0`). */
  async getHomeDashboard(): Promise<DashboardResponse> {
    const row = await this.repo.findByScope(HOME_SCOPE, HOME_SCOPE_ID);
    if (!row) {
      return {
        scope: HOME_SCOPE,
        scopeId: HOME_SCOPE_ID,
        revision: 0,
        isDefault: true,
        updatedAt: null,
        document: defaultHomeDashboardDocument(),
      };
    }
    return this.toResponse(row, false);
  }

  /**
   * Сохранение раскладки Главной с оптимистичной проверкой ревизии и
   * транзакционной публикацией `home.dashboard_updated` в outbox (I9).
   */
  async saveHomeDashboard(body: SaveDashboardBody, actor: AuthUser): Promise<DashboardResponse> {
    try {
      const saved = await this.txRunner.run(async (tx) => {
        const locked = await this.repo.lockRow(HOME_SCOPE, HOME_SCOPE_ID, tx);
        const currentRevision = locked?.revision ?? 0;
        if (currentRevision !== body.expectedRevision) {
          throw new DomainException(
            ErrorCode.HOME_DASHBOARD_REVISION_CONFLICT,
            'Dashboard revision conflict',
            { currentRevision },
          );
        }
        const normalizedDoc = normalizeDashboardDocument(body.document);
        const docJson = normalizedDoc as unknown as Prisma.InputJsonValue;
        const row = locked
          ? await this.repo.update(
              locked.id,
              {
                schemaVersion: normalizedDoc.schemaVersion,
                revision: locked.revision + 1,
                document: docJson,
                updatedBy: actor.id,
              },
              tx,
            )
          : await this.repo.create(
              {
                scope: HOME_SCOPE,
                scopeId: HOME_SCOPE_ID,
                schemaVersion: normalizedDoc.schemaVersion,
                document: docJson,
                updatedBy: actor.id,
              },
              tx,
            );
        await this.eventBus.emit(
          tx,
          HOME_EVENTS.DASHBOARD_UPDATED,
          { scope: HOME_SCOPE, scopeId: HOME_SCOPE_ID, revision: row.revision },
          { actorId: actor.id, aggregateType: 'dashboard', aggregateId: row.id },
        );
        return row;
      });
      return this.toResponse(saved, false);
    } catch (error) {
      // Гонка первого сохранения (`expectedRevision === 0`): два редактора
      // одновременно вставили первую строку — переводим P2002 в честный 409.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const latest = await this.repo.findByScope(HOME_SCOPE, HOME_SCOPE_ID);
        throw new DomainException(
          ErrorCode.HOME_DASHBOARD_REVISION_CONFLICT,
          'Dashboard revision conflict',
          { currentRevision: latest?.revision ?? 1 },
        );
      }
      throw error;
    }
  }

  /** Сброс Главной к системному шаблону с инкрементом ревизии и WS-событием. */
  async resetHomeDashboard(actor: AuthUser): Promise<DashboardResponse> {
    const preset = defaultHomeDashboardDocument();
    try {
      const saved = await this.txRunner.run(async (tx) => {
        const locked = await this.repo.lockRow(HOME_SCOPE, HOME_SCOPE_ID, tx);
        const docJson = preset as unknown as Prisma.InputJsonValue;
        const row = locked
          ? await this.repo.update(
              locked.id,
              {
                schemaVersion: preset.schemaVersion,
                revision: locked.revision + 1,
                document: docJson,
                updatedBy: actor.id,
              },
              tx,
            )
          : await this.repo.create(
              {
                scope: HOME_SCOPE,
                scopeId: HOME_SCOPE_ID,
                schemaVersion: preset.schemaVersion,
                document: docJson,
                updatedBy: actor.id,
              },
              tx,
            );
        await this.eventBus.emit(
          tx,
          HOME_EVENTS.DASHBOARD_UPDATED,
          { scope: HOME_SCOPE, scopeId: HOME_SCOPE_ID, revision: row.revision },
          { actorId: actor.id, aggregateType: 'dashboard', aggregateId: row.id },
        );
        return row;
      });
      return this.toResponse(saved, true);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const latest = await this.repo.findByScope(HOME_SCOPE, HOME_SCOPE_ID);
        throw new DomainException(
          ErrorCode.HOME_DASHBOARD_REVISION_CONFLICT,
          'Главную успел обновить другой редактор',
          { currentRevision: latest?.revision ?? 1 },
        );
      }
      throw error;
    }
  }

  /** Каталог доступных BI-источников, метрик и открытых каналов новостей. */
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
        // Метрики топа проектов требуют включённого модуля projects (I10).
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

  /** Короткий per-actor кэш виджетов Главной (10 с + singleflight + epoch, #1431). */
  private widgetEpoch = 0;
  private readonly widgetCache = new Map<string, { value: WidgetQueryResult; expiresAt: number }>();
  private readonly widgetInFlight = new Map<string, Promise<WidgetQueryResult>>();

  /** Сброс кэша виджетов Главной (при смене прав, состава проектов или отсутствий). */
  invalidateWidgetCache(): void {
    this.widgetEpoch += 1;
    this.widgetCache.clear();
    this.widgetInFlight.clear();
  }

  /** Выполнение декларативного BI-запроса виджета от имени `actor` (I8). */
  async queryWidget(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult> {
    const sourceKind = resolveQuerySource(query);
    const provider = this.registry.get(sourceKind);
    if (!provider) {
      return {
        status: 'module_disabled',
        generatedAt: new Date().toISOString(),
        data: null,
      };
    }
    const sortedPerms = [...actor.permissions].sort().join(',');
    const cacheKey = `${actor.id}:${sortedPerms}:${JSON.stringify(query)}`;
    const now = Date.now();
    const cached = this.widgetCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }
    const epochAtStart = this.widgetEpoch;
    const inflightKey = `${epochAtStart}:${cacheKey}`;
    const inflight = this.widgetInFlight.get(inflightKey);
    if (inflight) return inflight;
    const request = provider
      .execute(query, actor)
      .then((value) => {
        // Не кладём устаревший агрегат, если за время расчёта сменились права/состав проектов/отсутствия.
        if (this.widgetEpoch === epochAtStart) {
          if (this.widgetCache.size >= 300) {
            const oldest = this.widgetCache.keys().next().value;
            if (oldest !== undefined) this.widgetCache.delete(oldest);
          }
          this.widgetCache.set(cacheKey, { value, expiresAt: Date.now() + 10_000 });
        }
        return value;
      })
      .finally(() => {
        this.widgetInFlight.delete(inflightKey);
      });
    this.widgetInFlight.set(inflightKey, request);
    return request;
  }

  private toResponse(row: DashboardRow, isDefault: boolean): DashboardResponse {
    // Толерантное чтение: если JSONB в БД повреждён, отдаём системный пресет,
    // не роняя Главную страницу портала.
    const parsed = dashboardDocumentSchema.safeParse(row.document);
    return {
      scope: HOME_SCOPE,
      scopeId: row.scopeId,
      revision: row.revision,
      isDefault: isDefault || !parsed.success,
      updatedAt: row.updatedAt.toISOString(),
      document: parsed.success
        ? normalizeDashboardDocument(parsed.data)
        : defaultHomeDashboardDocument(),
    };
  }
}

/** Маппинг сущности BI-конструктора в домен-источник провайдера. */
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

/** Определяет домен-источник по виду запроса виджета. */
function resolveQuerySource(query: WidgetQueryBody): DashboardSourceKind {
  switch (query.kind) {
    case 'news_feed':
      return 'chat';
    case 'absences_today':
      return 'absences';
    case 'birthdays':
      return 'directory';
    case 'pivot':
    case 'table':
      return entityToSourceKind(query.builderQuery.entity);
    case 'kpi':
    case 'chart':
    case 'leaderboard':
      return query.builderQuery ? entityToSourceKind(query.builderQuery.entity) : query.source;
  }
}
