import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '../../../generated/prisma/client.js';

import { ProjectsRepository } from '../projects.repository.js';

const U1 = '00000000-0000-4000-8000-000000000011';
const P1 = '00000000-0000-4000-8000-000000000021';
const P2 = '00000000-0000-4000-8000-000000000022';

function textOf(sql: Prisma.Sql): string {
  return sql.strings.join('?');
}

describe('findPageWithPins', () => {
  it('использует двухшаговую индексную выборку и возвращает pinned_at и updated_at_iso из того же SELECT', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([
        {
          id: P1,
          pinned_at: '2026-12-23T12:00:00.123456Z',
          updated_at_iso: '2026-12-22T16:16:23.667941Z',
        },
      ])
      .mockResolvedValueOnce([
        { id: P2, pinned_at: null, updated_at_iso: '2026-12-22T16:16:23.667941Z' },
      ]);
    const findMany = vi.fn().mockResolvedValue([{ id: P2 }, { id: P1 }]);
    const repo = new ProjectsRepository({
      $queryRaw: queryRaw,
      project: { findMany },
    } as never);

    const firstPage = await repo.findPageWithPins(
      { participantOf: null, roleSource: null, myProjectIds: [], seeAll: true, pinUserId: U1 },
      null,
      2,
    );
    expect(queryRaw).toHaveBeenCalledTimes(2);
    expect(textOf(queryRaw.mock.calls[0]![0] as Prisma.Sql)).toContain('FROM project_pins pin');
    expect(textOf(queryRaw.mock.calls[0]![0] as Prisma.Sql)).toContain(
      'YYYY-MM-DD"T"HH24:MI:SS.US"Z"',
    );
    expect(textOf(queryRaw.mock.calls[0]![0] as Prisma.Sql)).toContain('AS updated_at_iso');
    expect(textOf(queryRaw.mock.calls[1]![0] as Prisma.Sql)).toContain('NOT EXISTS');
    expect(textOf(queryRaw.mock.calls[1]![0] as Prisma.Sql)).toContain('AS updated_at_iso');
    expect(firstPage.rows.map((row) => row.id)).toEqual([P1, P2]);
    expect(firstPage.pinnedAtMap.get(P1)).toBe('2026-12-23T12:00:00.123456Z');
    expect(firstPage.pinnedAtMap.has(P2)).toBe(false);
    expect(firstPage.updatedAtIsoMap.get(P1)).toBe('2026-12-22T16:16:23.667941Z');
    expect(firstPage.updatedAtIsoMap.get(P2)).toBe('2026-12-22T16:16:23.667941Z');
  });

  it('на странице 2+ передаёт cursor.at строкой с микросекундами без обрезки через JS Date (#1951)', async () => {
    const queryRaw = vi.fn().mockResolvedValueOnce([]);
    const repo = new ProjectsRepository({
      $queryRaw: queryRaw,
      project: { findMany: vi.fn().mockResolvedValue([]) },
    } as never);

    const microTs = '2026-12-22T16:16:23.667941Z';
    await repo.findPageWithPins(
      { participantOf: null, roleSource: null, myProjectIds: [], seeAll: true, pinUserId: U1 },
      { kind: 'activity', at: microTs, id: P1, pinnedAt: null },
      100,
    );
    const sql = queryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sql.values).toContain(microTs);
    // Ни один параметр SQL не должен быть объектом Date (иначе теряются микросекунды).
    expect(sql.values.some((v) => v instanceof Date)).toBe(false);
  });

  it('в ветке treeWhereSql без pinUserId также передаёт cursor.at строкой с микросекундами (#1951)', async () => {
    const queryRaw = vi.fn().mockResolvedValueOnce([]);
    const repo = new ProjectsRepository({
      $queryRaw: queryRaw,
      project: { findMany: vi.fn().mockResolvedValue([]) },
    } as never);

    const microTs = '2026-12-22T16:16:23.667941Z';
    await repo.findPageWithPins(
      {
        participantOf: null,
        roleSource: null,
        myProjectIds: [],
        seeAll: true,
        treeWhereSql: { strings: ['true'], values: [] } as unknown as Prisma.Sql,
      },
      { kind: 'activity', at: microTs, id: P1 },
      100,
    );
    const sql = queryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(textOf(sql)).toContain('AS updated_at_iso');
    expect(sql.values).toContain(microTs);
    expect(sql.values.some((v) => v instanceof Date)).toBe(false);
  });

  it('продолжает keyset-выборку внутри закреплённых строк при cursor.pinnedAt !== null', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ id: P2, pinned_at: '2026-12-22T12:00:00.654321Z' }])
      .mockResolvedValueOnce([]);
    const findMany = vi.fn().mockResolvedValue([{ id: P2 }]);
    const repo = new ProjectsRepository({
      $queryRaw: queryRaw,
      project: { findMany },
    } as never);

    const page = await repo.findPageWithPins(
      { participantOf: null, roleSource: null, myProjectIds: [], seeAll: true, pinUserId: U1 },
      {
        kind: 'activity',
        at: '2026-12-23T10:00:00.000Z',
        id: P1,
        pinnedAt: '2026-12-23T12:00:00.123456Z',
      },
      1,
    );
    const sql = textOf(queryRaw.mock.calls[0]![0] as Prisma.Sql);
    expect(sql).toContain('FROM project_pins pin');
    expect(sql).toContain('pin.pinned_at < ?::timestamptz');
    expect(sql).toContain('pin.pinned_at = ?::timestamptz');
    expect(page.pinnedAtMap.get(P2)).toBe('2026-12-22T12:00:00.654321Z');
  });

  it('на странице 2+ (cursor.pinnedAt === null) сразу читает projects с NOT EXISTS', async () => {
    const queryRaw = vi.fn().mockResolvedValueOnce([]);
    const repo = new ProjectsRepository({
      $queryRaw: queryRaw,
      project: { findMany: vi.fn().mockResolvedValue([]) },
    } as never);

    await repo.findPageWithPins(
      { participantOf: null, roleSource: null, myProjectIds: [], seeAll: true, pinUserId: U1 },
      { kind: 'activity', at: '2026-12-22T10:00:00.000Z', id: P1, pinnedAt: null },
      2,
    );
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(textOf(queryRaw.mock.calls[0]![0] as Prisma.Sql)).toContain('FROM projects p');
    expect(textOf(queryRaw.mock.calls[0]![0] as Prisma.Sql)).toContain('NOT EXISTS');
  });

  it('при не-дефолтной сортировке (name) использует LEFT JOIN project_pins с приоритетом закреплённых', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ id: P1, pinned_at: '2026-12-23T12:00:00.000000Z' }]);
    const findMany = vi.fn().mockResolvedValue([{ id: P1 }]);
    const repo = new ProjectsRepository({
      $queryRaw: queryRaw,
      project: { findMany },
    } as never);

    await repo.findPageWithPins(
      {
        participantOf: null,
        roleSource: null,
        myProjectIds: [],
        seeAll: true,
        pinUserId: U1,
        sortBy: 'name',
        sortDir: 'asc',
      },
      { kind: 'offset', offset: 0 },
      10,
    );
    const sql = textOf(queryRaw.mock.calls[0]![0] as Prisma.Sql);
    expect(sql).toContain('LEFT JOIN project_pins pin ON pin.project_id = p.id');
    expect(sql).toContain(
      'ORDER BY (pin.pinned_at IS NOT NULL) DESC, pin.pinned_at DESC NULLS LAST, p.name ASC, p.id ASC',
    );
  });
});
