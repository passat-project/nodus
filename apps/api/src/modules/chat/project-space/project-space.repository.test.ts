import { describe, expect, it, vi } from 'vitest';

import { ProjectSpaceRepository } from './project-space.repository.js';

const USER = '00000000-0000-4000-8000-000000000010';
const PROJECT = '00000000-0000-4000-8000-000000000100';

function flattenSql(callArg: { strings?: readonly string[] }): string {
  return (callArg.strings ?? []).join(' ');
}

describe('ProjectSpaceRepository (#1955)', () => {
  it('projectListAggregates и projectLastPreviews ограничивают треды каналов наблюдаемыми (thread_participants)', async () => {
    const prisma = { $queryRaw: vi.fn().mockResolvedValue([]) };
    const repo = new ProjectSpaceRepository(prisma as never);

    await repo.projectListAggregates(USER, [PROJECT]);
    await repo.projectLastPreviews(USER, [PROJECT]);

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
    const aggSql = flattenSql(prisma.$queryRaw.mock.calls[0]![0]);
    const previewSql = flattenSql(prisma.$queryRaw.mock.calls[1]![0]);

    for (const sql of [aggSql, previewSql]) {
      expect(sql).toContain("c.type <> 'project_channel' OR m.thread_root_id IS NULL");
      expect(sql).toContain('FROM thread_participants tp');
      expect(sql).toContain('WHERE r.conversation_id = c.id');
      expect(sql).toContain("c.type = 'project_channel'");
    }
  });
});
