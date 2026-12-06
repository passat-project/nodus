import { describe, expect, it, vi } from 'vitest';

import { ProjectSearchSourceProvider } from './project-search-source.provider.js';

describe('ProjectSearchSourceProvider tombstones (#1264)', () => {
  it('возвращает tombstone для отсутствующих проектов в load()', async () => {
    const prisma = { project: { findMany: vi.fn(async () => []) } };
    const provider = new ProjectSearchSourceProvider(
      prisma as never,
      { refs: vi.fn(async () => []) } as never,
    );
    expect(await provider.load([])).toEqual([]);
    expect(await provider.load(['p-missing'])).toEqual([
      expect.objectContaining({ type: 'project', id: 'p-missing', deleted: true }),
    ]);
  });
});
