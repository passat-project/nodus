import { describe, expect, it, vi } from 'vitest';

import type { PrismaService } from '../../../core/database/prisma.service.js';
import { buildRunningTimerDto, loadTodayTimerMeta } from '../time/timer-math.js';
import { buildTimeEntriesRbacSql } from './tasks-dashboard-builder.provider.js';
import { buildClosedTimeWhere, buildOpenTimeWhere } from './tasks-dashboard-filters.js';
import {
  appendLiveTimerRows,
  effectiveTimeEntryMinutesSql,
  loadOpenTimerRows,
  mergeMinutesByProject,
  mergeMinutesByUser,
  sumClosedAndOpenMinutes,
} from './tasks-dashboard-live-time.provider.js';

const NOW = new Date('2026-12-28T15:00:00.000Z');
const TODAY = new Date('2026-12-28T00:00:00.000Z');

describe('tasks-dashboard-live-time.provider (#1974)', () => {
  it('считает эффективные минуты для тикающего таймера, таймера на паузе и потолка 24ч', async () => {
    const findMany = vi.fn().mockResolvedValue([
      // Тикающий: 30 мин накоплено + 15 мин текущего сегмента = 45 мин, projectId из задачи.
      {
        userId: 'u-1',
        projectId: null,
        date: TODAY,
        startedAt: new Date(NOW.getTime() - 15 * 60 * 1000),
        pausedAt: null,
        accumulatedSeconds: 30 * 60,
        task: { projectId: 'p-1' },
      },
      // На паузе: 50 мин накоплено, текущий сегмент не прибавляется.
      {
        userId: 'u-2',
        projectId: 'p-2',
        date: TODAY,
        startedAt: new Date(NOW.getTime() - 120 * 60 * 1000),
        pausedAt: new Date(NOW.getTime() - 60 * 60 * 1000),
        accumulatedSeconds: 50 * 60,
        task: null,
      },
      // Слишком короткий (< 30 сек) — пропускается (0 мин).
      {
        userId: 'u-3',
        projectId: 'p-1',
        date: TODAY,
        startedAt: new Date(NOW.getTime() - 10 * 1000),
        pausedAt: null,
        accumulatedSeconds: 0,
        task: null,
      },
      // Зависший > 24 ч — ограничен потолком 1440 мин.
      {
        userId: 'u-4',
        projectId: 'p-3',
        date: TODAY,
        startedAt: new Date(NOW.getTime() - 30 * 60 * 60 * 1000),
        pausedAt: null,
        accumulatedSeconds: 0,
        task: null,
      },
    ]);
    const prisma = { timeEntry: { findMany } } as unknown as PrismaService;
    const where = { method: 'timer', endedAt: null };

    const rows = await loadOpenTimerRows(prisma, where, NOW);
    expect(rows).toEqual([
      { userId: 'u-1', projectId: 'p-1', minutes: 45, date: TODAY },
      { userId: 'u-2', projectId: 'p-2', minutes: 50, date: TODAY },
      { userId: 'u-4', projectId: 'p-3', minutes: 1440, date: TODAY },
    ]);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where, take: 500 }));
  });

  it('sumClosedAndOpenMinutes суммирует закрытые записи и открытые таймеры', async () => {
    const prisma = {
      timeEntry: {
        aggregate: vi.fn().mockResolvedValue({ _sum: { minutes: 120 } }),
        findMany: vi.fn().mockResolvedValue([
          {
            userId: 'u-1',
            projectId: 'p-1',
            date: TODAY,
            startedAt: new Date(NOW.getTime() - 40 * 60 * 1000),
            pausedAt: null,
            accumulatedSeconds: 0,
            task: null,
          },
        ]),
      },
    } as unknown as PrismaService;

    const total = await sumClosedAndOpenMinutes(
      prisma,
      { method: 'manual' },
      { method: 'timer', endedAt: null },
      NOW,
    );
    expect(total).toBe(160);
  });

  it('слияние по пользователям, проектам и датам учитывает живые таймеры', () => {
    const live = [
      { userId: 'u-1', projectId: 'p-1', minutes: 35, date: TODAY },
      { userId: 'u-2', projectId: null, minutes: 20, date: TODAY },
    ];
    expect(
      appendLiveTimerRows([{ userId: 'u-1', projectId: 'p-1', minutes: 60, date: TODAY }], live),
    ).toHaveLength(3);

    const byUser = mergeMinutesByUser([{ userId: 'u-1', minutes: 60 }], live);
    expect(byUser.get('u-1')).toBe(95);
    expect(byUser.get('u-2')).toBe(20);

    const byProject = mergeMinutesByProject([{ projectId: 'p-1', minutes: 60 }], live);
    expect(byProject.get('p-1')).toBe(95);
    expect(byProject.size).toBe(1);
  });

  it('buildOpenTimeWhere сохраняет 4-уровневую RLS и отбирает только открытые таймеры', () => {
    const viewer = {
      id: 'u-1',
      permissions: [],
      subordinateIds: [],
      visibleProjectIds: ['p-1'],
      hiddenProjectIds: ['p-secret'],
    };
    const access = { viewer, supervisedProjectIds: [], personalOnly: true };
    const openWhere = buildOpenTimeWhere({}, TODAY, NOW, undefined, undefined, access);
    const closedWhere = buildClosedTimeWhere({}, TODAY, NOW, undefined, undefined, access);

    expect(JSON.stringify(openWhere)).toContain('"method":"timer","endedAt":null');
    expect(JSON.stringify(openWhere)).toContain('"userId":"u-1"');
    expect(JSON.stringify(closedWhere)).toContain('"endedAt":{"not":null}');

    // Fail-closed при попытке подставить чужой userId в личном отчёте.
    const forbidden = buildOpenTimeWhere({}, TODAY, NOW, 'u-other', undefined, access);
    expect(forbidden).toEqual({ id: { in: [] } });
  });

  it('SQL BI-конструктора включает открытые таймеры и вычисляет их минуты на лету', () => {
    const viewer = {
      id: 'u-1',
      permissions: [],
      subordinateIds: [],
      visibleProjectIds: [],
      hiddenProjectIds: [],
    };
    const parts = buildTimeEntriesRbacSql(viewer, [], null, [], true);
    const joined = parts.map((p) => p.sql).join(' ');
    expect(joined).not.toContain('ended_at" IS NOT NULL');

    const expr = effectiveTimeEntryMinutesSql('te');
    expect(expr.sql).toContain('accumulated_seconds');
    expect(expr.sql).toContain('LEAST(1440');
  });

  it('loadTodayTimerMeta и buildRunningTimerDto возвращают todayClosedMinutes и startedToday', async () => {
    const sumClosedMinutesForUserOnDate = vi.fn().mockResolvedValue(185);
    const todayMeta = await loadTodayTimerMeta(
      { sumClosedMinutesForUserOnDate },
      'u-1',
      TODAY,
      NOW,
    );
    expect(todayMeta).toEqual({ todayClosedMinutes: 185, startedToday: true });

    const yesterdayMeta = await loadTodayTimerMeta(
      { sumClosedMinutesForUserOnDate },
      'u-1',
      new Date('2026-12-27T00:00:00.000Z'),
      NOW,
    );
    expect(yesterdayMeta).toEqual({ todayClosedMinutes: 185, startedToday: false });

    const dto = buildRunningTimerDto(
      {
        id: 'e-1',
        startedAt: new Date(NOW.getTime() - 120_000),
        pausedAt: null,
        accumulatedSeconds: 60,
        task: { id: 't-1', number: 12, title: 'Задача' },
      },
      NOW,
      todayMeta,
    );
    expect(dto.elapsedSeconds).toBe(180);
    expect(dto.todayClosedMinutes).toBe(185);
    expect(dto.startedToday).toBe(true);
  });
});
