import { Inject, Injectable } from '@nestjs/common';
import {
  Permission,
  ui,
  type AuthUser,
  type ChartPoint,
  type DashboardAbsenceItem,
  type DashboardSourceKind,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';

import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import type { DashboardSourceProvider } from '../../../core/ports/dashboard-source.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { AbsencesQueryService } from '../absences-query.service.js';

/**
 * BI-провайдер модуля `absences` (#1201, ADR-0058): «Кого нет сегодня»,
 * счётчик отсутствующих и распределение по причинам. Полностью переиспользует
 * `AbsencesQueryService.current(actor)`, сохраняя приватность закрытых причин (#1097).
 */
@Injectable()
export class AbsencesDashboardProvider implements DashboardSourceProvider {
  readonly dashboardSourceKind: DashboardSourceKind = 'absences';

  constructor(
    private readonly flags: FeatureFlagService,
    private readonly queryService: AbsencesQueryService,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
  ) {}

  async isAvailable(): Promise<boolean> {
    return this.flags.isEnabled('absences');
  }

  async execute(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult> {
    const generatedAt = new Date().toISOString();
    if (!(await this.isAvailable())) {
      return { status: 'module_disabled', generatedAt, data: null };
    }
    // Совпадает с `@RequirePermissions(Permission.DIRECTORY_READ)` в AbsencesController (S1A-10).
    if (!actor.permissions.includes(Permission.DIRECTORY_READ)) {
      return { status: 'no_access', generatedAt, data: null };
    }
    const current = await this.queryService.current(actor);
    const filters = query.kind === 'kpi' || query.kind === 'chart' ? query.filters : undefined;
    const deptSet =
      filters?.departmentId && this.profiles.findIdsByDepartment
        ? new Set(
            await this.profiles.findIdsByDepartment(
              filters.departmentId === 'no-department' ? null : filters.departmentId,
            ),
          )
        : null;
    const activeItems = current.items.filter(
      (item) =>
        item.state === 'active' &&
        (!filters?.absenceType || item.type === filters.absenceType) &&
        (!filters?.userId || item.userId === filters.userId) &&
        (!deptSet || deptSet.has(item.userId)),
    );

    if (query.kind === 'kpi' && query.metric === 'absences_today_count') {
      return {
        status: 'ok',
        generatedAt,
        data: {
          kind: 'kpi',
          value: activeItems.length,
          previousValue: null,
          deltaPercent: null,
        },
      };
    }

    if (query.kind === 'chart' && query.metric === 'absences_by_type') {
      if (activeItems.length === 0) {
        return { status: 'empty', generatedAt, data: { kind: 'chart', points: [], total: 0 } };
      }
      const counts = new Map<string, number>();
      for (const item of activeItems) {
        counts.set(item.type, (counts.get(item.type) ?? 0) + 1);
      }
      const points: ChartPoint[] = [...counts.entries()]
        .map(([type, value]) => ({
          key: type,
          label: ui.absences.types[type as keyof typeof ui.absences.types] ?? type,
          value,
        }))
        .sort((a, b) => b.value - a.value);
      return {
        status: 'ok',
        generatedAt,
        data: { kind: 'chart', unit: 'чел.', points, total: activeItems.length },
      };
    }

    if (query.kind === 'absences_today') {
      const filtered = query.showUpcoming ? current.items : activeItems;
      const ordered = [...filtered]
        .sort((a, b) => {
          if (a.state !== b.state) return a.state === 'active' ? -1 : 1;
          return a.startDate.localeCompare(b.startDate);
        })
        .slice(0, query.limit);

      if (ordered.length === 0) {
        return {
          status: 'empty',
          generatedAt,
          data: { kind: 'absences_today', todayCount: activeItems.length, items: [] },
        };
      }
      const refs = await this.profiles.findRefs(ordered.map((item) => item.userId));
      const refMap = new Map(refs.map((r) => [r.id, r]));
      const items: DashboardAbsenceItem[] = [];
      for (const entry of ordered) {
        const user = refMap.get(entry.userId);
        if (!user) continue;
        items.push({
          user,
          type: entry.type,
          startDate: entry.startDate,
          endDate: entry.endDate,
          isCurrent: entry.state === 'active',
        });
      }
      return {
        status: items.length > 0 ? 'ok' : 'empty',
        generatedAt,
        data: { kind: 'absences_today', todayCount: activeItems.length, items },
      };
    }

    return { status: 'empty', generatedAt, data: null };
  }
}
