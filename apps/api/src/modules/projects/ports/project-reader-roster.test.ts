import { describe, expect, it, vi } from 'vitest';

import {
  asValues,
  effectiveProjectValues,
  toNodeContext,
  toProjectContext,
  uniqueNodes,
} from './project-reader.mappers.js';
import { ProjectReaderProvider } from './project-reader.provider.js';

/** Модульные тесты `ProjectReaderProvider.roster` (активные сотрудники) и `project-reader.mappers` (#1711). */
describe('ProjectReaderProvider.roster и project-reader.mappers (#1711)', () => {
  it('roster фильтрует неактивных участников и выставляет managerActive=false для уволенного ГИПа', async () => {
    const projects = {
      findById: vi.fn(async () => ({ id: 'p-1', managerId: 'u-mgr-fired' })),
    };
    const participants = {
      rosterUserIds: vi.fn(async () => ['u-active', 'u-fired']),
    };
    const userProfiles = {
      filterActiveUserIds: vi.fn(async () => ['u-active']),
    };
    const provider = new ProjectReaderProvider(
      projects as never,
      { liveProjectTypeIds: vi.fn(async () => []) } as never,
      participants as never,
      {} as never,
      { isEnabled: vi.fn(async () => true) } as never,
      { get: vi.fn() } as never,
      undefined,
      undefined,
      userProfiles as never,
    );

    const roster = await provider.roster('p-1');
    expect(roster).toEqual({
      managerId: 'u-mgr-fired',
      managerActive: false,
      memberIds: ['u-active'],
    });
  });

  it('мапперы корректно преобразуют контексты проекта, узла и дедуплицируют узлы', () => {
    const now = new Date('2026-12-01T00:00:00Z');
    expect(asValues(null)).toEqual({});
    expect(asValues({ a: 1 })).toEqual({ a: 1 });
    expect(
      effectiveProjectValues(
        { id: 'p1', name: 'П', color: 'blue', visibility: 'open', typeId: 't1', values: { a: 1 } },
        {
          values: { b: 2 },
        } as never,
      ),
    ).toEqual({ a: 1, b: 2 });
    expect(
      toProjectContext({
        id: 'p1',
        name: 'П',
        typeId: 't1',
        portfolioId: null,
        customFields: { k: 'v' },
        createdAt: now,
      }),
    ).toMatchObject({ id: 'p1', values: { k: 'v' } });
    expect(
      toNodeContext({
        id: 'n1',
        projectId: 'p1',
        parentId: null,
        kindId: 'k1',
        name: 'Узел',
        customFields: null,
        createdAt: now,
      }),
    ).toMatchObject({ id: 'n1', values: {} });
    expect(uniqueNodes([{ id: '1' }, { id: '2' }, { id: '1' }])).toEqual([
      { id: '1' },
      { id: '2' },
    ]);
  });
});
