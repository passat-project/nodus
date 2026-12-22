import { describe, expect, it, vi } from 'vitest';
import { SYSTEM_FIELD_IDS } from '@nodus/contracts';

import { ProjectSearchSourceProvider } from './project-search-source.provider.js';

describe('ProjectSearchSourceProvider tombstones и индексация шифра (#1264, #1774)', () => {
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

  it('индексирует системный атрибут «Шифр» в payload.code и keywords с fallback на customFields (#1774)', async () => {
    const now = new Date('2026-12-22T12:00:00.000Z');
    const rows = [
      {
        id: 'p-formula',
        name: 'Жилой дом №1',
        description: '',
        status: 'active',
        visibility: 'open',
        customFields: { [SYSTEM_FIELD_IDS.projectCode]: '05-26' },
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'p-fallback',
        name: 'Школа №3',
        description: '',
        status: 'active',
        visibility: 'open',
        customFields: { [SYSTEM_FIELD_IDS.projectCode]: '50-23/37.1' },
        createdAt: now,
        updatedAt: now,
      },
    ];
    const prisma = { project: { findMany: vi.fn(async () => rows) } };
    const reader = {
      refs: vi.fn(async () => [
        { id: 'p-formula', code: '05-26-Ф', name: 'Жилой дом №1', color: 'blue' },
      ]),
    };
    const provider = new ProjectSearchSourceProvider(prisma as never, reader as never);

    const docs = await provider.load(['p-formula', 'p-fallback']);
    expect(docs).toHaveLength(2);
    expect(docs[0]).toMatchObject({
      type: 'project',
      id: 'p-formula',
      keywords: '05-26-Ф',
      payload: expect.objectContaining({ code: '05-26-Ф', status: 'active' }),
    });
    expect(docs[1]).toMatchObject({
      type: 'project',
      id: 'p-fallback',
      keywords: '50-23/37.1',
      payload: expect.objectContaining({ code: '50-23/37.1', status: 'active' }),
    });
  });
});
