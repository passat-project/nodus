import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  Permission,
  type AuthUser,
  type BiBuilderEntitySchemaMeta,
  type DashboardSourceKind,
  type DrilldownQueryBody,
  type DrilldownResponse,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import {
  companyTodayIso,
  computeDeltaPercent,
  resolvePeriodBounds,
  resolveWeekBounds,
} from '../../../core/ports/dashboard-period.js';
import type { DashboardSourceProvider } from '../../../core/ports/dashboard-source.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import {
  buildLetterConfidentialityWhere,
  buildLetterCrossFilterWhere,
  buildLettersRbacSql,
  type LetterDashboardCrossFilters,
} from './correspondence-dashboard-rbac.js';
import {
  computeLettersByDirection,
  computeLettersByStage,
  computeLettersTrend,
  describeLettersSchemas,
  executeLetterExtendedMetric,
  executeLettersBuilder,
  executeLettersDrilldown,
  resolveLetterScopeProjectIds,
} from './correspondence-dashboard-builder.provider.js';

/**
 * BI-провайдер модуля `correspondence` (#1201, ADR-0058): входящие, исходящие,
 * очередь «Новые» (только для `correspondence.register`), просроченные ответы,
 * статусы и динамика регистрации. Конфиденциальные письма фильтруются тем же
 * условием, что в `LettersQueryService`, удалённый спам (`deletedAt`) исключён (I8).
 */
@Injectable()
export class CorrespondenceDashboardProvider implements DashboardSourceProvider {
  readonly dashboardSourceKind: DashboardSourceKind = 'correspondence';

  constructor(
    private readonly prisma: PrismaService,
    private readonly flags: FeatureFlagService,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Optional() @Inject(USER_PROFILE_READER) private readonly profiles?: UserProfileReader,
    @Optional() @Inject(PROJECT_READER) private readonly projectReader?: ProjectReader,
    @Optional() @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields?: CustomFieldRegistry,
  ) {}

  async isAvailable(): Promise<boolean> {
    return this.flags.isEnabled('correspondence');
  }

  /** Базовый фильтр видимых зарегистрированных писем с учётом кросс-фильтров и скрытых проектов (I8, #2038). */
  private registeredWhere(
    actor: AuthUser,
    filters?: LetterDashboardCrossFilters,
    deptUserIds?: readonly string[],
    hiddenProjectIds?: readonly string[],
  ): Prisma.LetterWhereInput {
    return {
      AND: [
        { deletedAt: null, registeredAt: { not: null } },
        buildLetterConfidentialityWhere(actor, hiddenProjectIds),
        ...buildLetterCrossFilterWhere(filters, deptUserIds, true),
      ],
    };
  }

  async execute(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult> {
    const generatedAt = new Date().toISOString();
    if (!(await this.isAvailable())) {
      return { status: 'module_disabled', generatedAt, data: null };
    }
    if (
      query.kind === 'pivot' ||
      query.kind === 'table' ||
      ('builderQuery' in query && query.builderQuery)
    ) {
      return this.executeBuilderQuery(query, actor);
    }
    if (query.kind !== 'kpi' && query.kind !== 'chart') {
      return { status: 'empty', generatedAt, data: null };
    }

    const emptyKpiData = {
      kind: 'kpi' as const,
      value: 0,
      ...(query.metric === 'letters_spent_hours'
        ? { valueFormat: 'duration_minutes' as const }
        : {}),
      previousValue: null,
      deltaPercent: null,
    };
    const scopeProjectIds = await resolveLetterScopeProjectIds(
      query.scopeContext,
      actor,
      this.projectReader,
    );
    if (scopeProjectIds !== null && scopeProjectIds.length === 0) {
      if (query.kind === 'kpi') {
        return { status: 'ok', generatedAt, data: emptyKpiData };
      }
      return { status: 'empty', generatedAt, data: null };
    }

    // Защита от утечки переписки секретных проектов (I8): неконфиденциальное письмо
    // может быть привязано к секретному проекту, но постороннему связь маскируется,
    // поэтому кросс-фильтр `projectId` допускается только для видимых актёру проектов (fail-closed).
    if (query.filters?.projectId) {
      const refs = this.projectReader
        ? await this.projectReader.refsFor(actor, [query.filters.projectId])
        : [];
      if (refs.length === 0) {
        if (query.kind === 'kpi') {
          return { status: 'ok', generatedAt, data: emptyKpiData };
        }
        return { status: 'empty', generatedAt, data: null };
      }
    }

    const bounds = query.filters?.weekStart
      ? resolveWeekBounds(query.filters.weekStart)
      : resolvePeriodBounds(query.period, new Date(), query.customRange);

    const [deptUserIds, viewScope] = await Promise.all([
      query.filters?.departmentId && this.profiles?.findIdsByDepartment
        ? this.profiles.findIdsByDepartment(
            query.filters.departmentId === 'no-department' ? null : query.filters.departmentId,
          )
        : Promise.resolve(undefined),
      !actor.permissions.includes(Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL) &&
      this.projectReader?.viewScopeFor
        ? this.projectReader.viewScopeFor(actor)
        : Promise.resolve(null),
    ]);
    const hiddenProjectIds = viewScope?.hiddenProjectIds;

    if (query.kind === 'kpi') {
      const rbacSql = buildLettersRbacSql(
        actor,
        scopeProjectIds,
        query.filters,
        deptUserIds,
        hiddenProjectIds,
      );
      const ext = await executeLetterExtendedMetric(
        this.prisma,
        query.metric,
        rbacSql,
        bounds.from,
        bounds.to,
        generatedAt,
      );
      if (ext) return ext;
    }

    const rawBase = this.registeredWhere(actor, query.filters, deptUserIds, hiddenProjectIds);
    const base: Prisma.LetterWhereInput =
      scopeProjectIds !== null
        ? { AND: [rawBase, { projectId: { in: scopeProjectIds } }] }
        : rawBase;

    if (query.kind === 'kpi') {
      if (query.metric === 'letters_incoming' || query.metric === 'letters_outgoing') {
        const direction = query.metric === 'letters_incoming' ? 'incoming' : 'outgoing';
        const current = await this.prisma.letter.count({
          where: {
            AND: [
              base,
              { direction },
              ...(bounds.from ? [{ registeredAt: { gte: bounds.from, lte: bounds.to } }] : []),
            ],
          },
        });
        const previous =
          bounds.prevFrom && bounds.prevTo
            ? await this.prisma.letter.count({
                where: {
                  AND: [
                    base,
                    { direction, registeredAt: { gte: bounds.prevFrom, lt: bounds.prevTo } },
                  ],
                },
              })
            : null;
        return {
          status: 'ok',
          generatedAt,
          data: {
            kind: 'kpi',
            value: current,
            previousValue: previous,
            deltaPercent: computeDeltaPercent(current, previous),
          },
        };
      }

      if (query.metric === 'letters_new_queue') {
        if (
          !actor.permissions.includes(Permission.CORRESPONDENCE_REGISTER) ||
          query.filters?.letterDirection === 'outgoing'
        ) {
          return {
            status: 'ok',
            generatedAt,
            data: { kind: 'kpi', value: 0, previousValue: null, deltaPercent: null },
          };
        }
        // Очередь новых писем к регистрации: только видимые актёру открытые входящие без номера
        // с учётом конфиденциальности, кросс-фильтров полотна и рамки проекта/портфеля (SEC-17, I8).
        const value = await this.prisma.letter.count({
          where: {
            AND: [
              {
                deletedAt: null,
                direction: 'incoming',
                registeredAt: null,
                systemState: { not: 'closed' },
              },
              buildLetterConfidentialityWhere(actor, hiddenProjectIds),
              ...(scopeProjectIds !== null ? [{ projectId: { in: scopeProjectIds } }] : []),
              ...buildLetterCrossFilterWhere(query.filters, deptUserIds, false),
            ],
          },
        });
        return {
          status: 'ok',
          generatedAt,
          data: { kind: 'kpi', value, previousValue: null, deltaPercent: null },
        };
      }

      if (query.metric === 'letters_overdue') {
        const today = new Date(`${companyTodayIso()}T00:00:00.000Z`);
        const value = await this.prisma.letter.count({
          where: {
            AND: [base, { systemState: { not: 'closed' }, responseDeadline: { lt: today } }],
          },
        });
        return {
          status: 'ok',
          generatedAt,
          data: { kind: 'kpi', value, previousValue: null, deltaPercent: null },
        };
      }
    }

    if (query.kind === 'chart') {
      if (query.metric === 'letters_by_direction') {
        return computeLettersByDirection(this.prisma, base, bounds.from, bounds.to, generatedAt);
      }

      if (query.metric === 'letters_by_stage') {
        return computeLettersByStage(
          this.prisma,
          this.catalog,
          base,
          bounds.from,
          bounds.to,
          generatedAt,
        );
      }

      if (query.metric === 'letters_trend') {
        return computeLettersTrend(this.prisma, base, bounds.from, bounds.to, generatedAt);
      }
    }

    return { status: 'empty', generatedAt, data: null };
  }

  /** Выполнение No-Code BI-конструктора (`letters`) поверх RLS конфиденциальности. */
  async executeBuilderQuery(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult> {
    if (!(await this.isAvailable())) {
      return { status: 'module_disabled', generatedAt: new Date().toISOString(), data: null };
    }
    return executeLettersBuilder(this.prisma, query, actor, this.projectReader, this.customFields);
  }

  /** Drill-down («Показать записи») по письмам строго поверх RLS. */
  async drillDown(body: DrilldownQueryBody, actor: AuthUser): Promise<DrilldownResponse> {
    if (!(await this.isAvailable())) return { title: 'Корреспонденция', items: [], total: 0 };
    return executeLettersDrilldown(this.prisma, body, actor, this.projectReader, this.customFields);
  }

  /** Схема сущности `letters` для конструктора. */
  async describeSchema(): Promise<BiBuilderEntitySchemaMeta[]> {
    if (!(await this.isAvailable())) return [];
    return describeLettersSchemas(this.prisma, this.customFields);
  }
}
