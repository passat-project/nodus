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
  it('использует двухшаговую индексную выборку и возвращает pinned_at из того же снимка SQL', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ id: P1, pinned_at: '2026-12-23T12:00:00.123456Z' }])
      .mockResolvedValueOnce([{ id: P2, pinned_at: null }]);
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
    expect(textOf(queryRaw.mock.calls[1]![0] as Prisma.Sql)).toContain('NOT EXISTS');
    expect(firstPage.rows.map((row) => row.id)).toEqual([P1, P2]);
    expect(firstPage.pinnedAtMap.get(P1)).toBe('2026-12-23T12:00:00.123456Z');
    expect(firstPage.pinnedAtMap.has(P2)).toBe(false);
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
});
