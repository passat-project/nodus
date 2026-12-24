import { describe, expect, it, vi } from 'vitest';

import type { PrismaClient } from '../../generated/prisma/client.js';
import type { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import {
  countProjectsInStages,
  findProjectRefRowsByIds,
  lockProjectRowForUpdate,
  restateProjectsByStage,
} from './projects-queries.helper.js';
import { ProjectsRepository } from './projects.repository.js';

const P1 = '00000000-0000-4000-8000-000000000001';
const P2 = '00000000-0000-4000-8000-000000000002';
const STAGE_1 = '00000000-0000-4000-8000-000000000011';
const STAGE_2 = '00000000-0000-4000-8000-000000000012';
const TYPE_1 = '00000000-0000-4000-8000-000000000021';
const USER_1 = '00000000-0000-4000-8000-000000000031';

describe('projects-queries.helper', () => {
  it('lockProjectRowForUpdate: маппит строку в camelCase или возвращает null', async () => {
    const now = new Date('2026-12-01T10:00:00.000Z');
    const tx = {
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([
          {
            id: P1,
            visibility: 'secret',
            status: 'active',
            stage_id: STAGE_1,
            system_state: 'in_progress',
            archived_at: now,
          },
        ])
        .mockResolvedValueOnce([]),
    } as unknown as TransactionClient;

    await expect(lockProjectRowForUpdate(tx, P1)).resolves.toEqual({
      id: P1,
      visibility: 'secret',
      status: 'active',
      stageId: STAGE_1,
      systemState: 'in_progress',
      archivedAt: now,
    });
    await expect(lockProjectRowForUpdate(tx, P2)).resolves.toBeNull();
  });

  it('countProjectsInStages: возвращает {} для пустого списка и считает проекты с учётом видимости', async () => {
    const groupBy = vi.fn(async () => [
      { stageId: STAGE_1, _count: { _all: 3 } },
      { stageId: STAGE_2, _count: { _all: 1 } },
    ]);
    const client = { project: { groupBy } } as unknown as PrismaClient;

    await expect(countProjectsInStages(client, [])).resolves.toEqual({});
    expect(groupBy).not.toHaveBeenCalled();

    await expect(countProjectsInStages(client, [STAGE_1, STAGE_1, STAGE_2])).resolves.toEqual({
      [STAGE_1]: 3,
      [STAGE_2]: 1,
    });
    expect(groupBy).toHaveBeenLastCalledWith({
      by: ['stageId'],
      where: { stageId: { in: [STAGE_1, STAGE_2] } },
      _count: { _all: true },
    });

    await countProjectsInStages(client, [STAGE_1], USER_1);
    expect(groupBy).toHaveBeenLastCalledWith({
      by: ['stageId'],
      where: {
        stageId: { in: [STAGE_1] },
        OR: [{ visibility: 'open' }, { participants: { some: { userId: USER_1 } } }],
      },
      _count: { _all: true },
    });
  });

  it('restateProjectsByStage: возвращает число пересчитанных проектов для финальных и обычных стадий', async () => {
    const prisma = {
      $executeRaw: vi.fn().mockResolvedValueOnce(4).mockResolvedValueOnce(2),
    } as unknown as PrismaClient;

    await expect(restateProjectsByStage(prisma, STAGE_1, 'closed')).resolves.toBe(4);
    await expect(restateProjectsByStage(prisma, STAGE_1, 'in_progress')).resolves.toBe(2);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(2);
  });

  it('findProjectRefRowsByIds: пустой массив → [], непустой → дедупликация и маппинг customFields', async () => {
    const findMany = vi.fn(async () => [
      {
        id: P1,
        typeId: TYPE_1,
        customFields: { code: 'П-01' },
        name: 'Объект А',
        color: 'blue',
        visibility: 'open',
      },
    ]);
    const prisma = { project: { findMany } } as unknown as PrismaClient;

    await expect(findProjectRefRowsByIds(prisma, [])).resolves.toEqual([]);
    expect(findMany).not.toHaveBeenCalled();

    await expect(findProjectRefRowsByIds(prisma, [P1, P1])).resolves.toEqual([
      {
        id: P1,
        typeId: TYPE_1,
        values: { code: 'П-01' },
        name: 'Объект А',
        color: 'blue',
        visibility: 'open',
      },
    ]);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: [P1] } } }));
  });
});

describe('ProjectsRepository batch reads', () => {
  it('findByIds и findVisibilitiesByIds: пустой массив не бьёт в БД, непустой дедуплицирует ID', async () => {
    const findMany = vi
      .fn()
      .mockResolvedValueOnce([{ id: P1 }, { id: P2 }])
      .mockResolvedValueOnce([
        { id: P1, visibility: 'open' },
        { id: P2, visibility: 'secret' },
      ]);
    const repo = new ProjectsRepository({ project: { findMany } } as unknown as PrismaService);

    await expect(repo.findByIds([])).resolves.toEqual([]);
    await expect(repo.findVisibilitiesByIds([])).resolves.toEqual(new Map());
    expect(findMany).not.toHaveBeenCalled();

    const rows = await repo.findByIds([P1, P2, P1]);
    expect(rows).toEqual([{ id: P1 }, { id: P2 }]);
    expect(findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { id: { in: [P1, P2] } } }),
    );

    const vis = await repo.findVisibilitiesByIds([P1, P2, P2]);
    expect(vis).toEqual(
      new Map([
        [P1, 'open'],
        [P2, 'secret'],
      ]),
    );
    expect(findMany).toHaveBeenLastCalledWith({
      select: { id: true, visibility: true },
      where: { id: { in: [P1, P2] } },
    });
  });
});
