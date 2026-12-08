import { describe, expect, it, vi } from 'vitest';
import type { ProjectSchemeCard, ProjectSchemeDocument } from '@nodus/contracts';

import { ProjectSchemeEngineService } from './project-scheme-engine.service.js';

const P1 = '00000000-0000-4000-8000-000000000001';
const F1 = '00000000-0000-4000-8000-000000000010';
const F2 = '00000000-0000-4000-8000-000000000011';
const MGR = '00000000-0000-4000-8000-000000000020';
const TTYPE = '00000000-0000-4000-8000-000000000030';

/** Создаёт базовую карточку схемы проекта для тестов сервиса движка. */
function makeCard(id: string, overrides: Partial<ProjectSchemeCard> = {}): ProjectSchemeCard {
  return {
    id,
    areaId: null,
    typeId: TTYPE,
    name: `Карточка ${id}`,
    title: { kind: 'literal', value: `Название ${id}` },
    description: null,
    fields: [],
    deadline: { kind: 'none' },
    assignee: { kind: 'project_role', role: 'manager' },
    createdBy: 'scheme',
    quantity: { kind: 'single' },
    place: 'area_folder',
    joinMode: 'all',
    condition: null,
    enabled: true,
    portsCollapsed: false,
    position: { x: 0, y: 0 },
    ...overrides,
  };
}

/** Создаёт объект области схемы проекта. */
const areaOf = (
  id: string,
  treeNodeId: string,
  condition: ProjectSchemeDocument['areas'][0]['condition'] = null,
) => ({
  id,
  treeNodeId,
  condition,
  position: { x: 0, y: 0 },
  collapsed: false,
});

describe('ProjectSchemeEngineService — покрытие веток', () => {
  /** Создаёт сервис движка схемы с управляемыми моками проекта и папок. */
  function makeService(opts: { project: unknown; nodes?: unknown[] }) {
    const taskCreator = { create: vi.fn(async () => ({ id: 't-new' })) };
    const service = new ProjectSchemeEngineService(
      { findById: vi.fn(async () => opts.project) } as never,
      { listByProject: vi.fn(async () => opts.nodes ?? []) } as never,
      { rowsOfProject: vi.fn(async () => []) } as never,
      { resolveForProject: vi.fn(async () => ({ userId: null, roleName: null })) } as never,
      { emit: vi.fn(async () => undefined) } as never,
      taskCreator as never,
      { definitions: vi.fn(async () => []) } as never,
      { projectSchemeTasks: vi.fn(async () => []) } as never,
    );
    return { service, taskCreator };
  }

  it('startForProjectInTx и startForFoldersInTx возвращают [] для пустых и архивных проектов', async () => {
    expect(
      await makeService({ project: null }).service.startForProjectInTx({} as never, P1, MGR),
    ).toEqual([]);
    const archived = { id: P1, archivedAt: new Date(), schemeJson: null };
    expect(
      await makeService({ project: archived }).service.startForProjectInTx({} as never, P1, MGR),
    ).toEqual([]);
    const empty = {
      id: P1,
      archivedAt: null,
      schemeJson: { areas: [], cards: [], edges: [], milestones: [] },
    };
    expect(
      await makeService({ project: empty }).service.startForProjectInTx({} as never, P1, MGR),
    ).toEqual([]);
    expect(
      await makeService({ project: null }).service.startForFoldersInTx({} as never, P1, [], MGR),
    ).toEqual([]);
    expect(
      await makeService({ project: null }).service.startForFoldersInTx({} as never, P1, [F1], MGR),
    ).toEqual([]);
  });

  it('startForProjectInTx, startForFoldersInTx и createWorkForCardInTx покрывают области, workdays и relation', async () => {
    const scheme: ProjectSchemeDocument = {
      areas: [
        areaOf('a-true', 'tn-1'),
        areaOf('a-false', 'tn-2', { kind: 'formula', formula: { kind: 'literal', value: false } }),
      ],
      cards: [
        makeCard('c-area', { areaId: 'a-true', deadline: { kind: 'workdays', days: 2 } }),
        makeCard('c-skip', { areaId: 'a-false' }),
      ],
      edges: [],
      milestones: [],
    };
    const nodes = [
      { id: F1, parentId: null, treeNodeId: 'tn-1', kindId: 'k1', name: 'П1', customFields: {} },
      { id: F2, parentId: null, treeNodeId: 'tn-2', kindId: 'k2', name: 'П2', customFields: {} },
    ];
    const project = {
      id: P1,
      name: 'П',
      managerId: MGR,
      visibility: 'open',
      archivedAt: null,
      customFields: {},
      schemeJson: scheme,
    };
    const { service, taskCreator } = makeService({ project, nodes });
    expect(await service.startForProjectInTx({} as never, P1, MGR)).toEqual(['t-new']);
    expect(await service.startForFoldersInTx({} as never, P1, [F1, F2], MGR)).toEqual(['t-new']);

    await service.createWorkForCardInTx({
      tx: {} as never,
      project: project as never,
      card: makeCard('c-rel', { place: 'source_related', relation: 'blocks' }),
      folder: null,
      allNodes: [],
      creatorId: MGR,
      source: { kind: 'task', id: 'src' },
      stepId: 'edge:e1',
      valueKey: 'v',
      overrideDeadline: '2026-12-31T00:00:00.000Z',
      parentTaskId: 'p-1',
      relatedTaskId: 'r-1',
      targetNodeId: F1,
      dedupeMode: 'none',
    });
    expect(taskCreator.create).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        nodeId: F1,
        deadline: '2026-12-31T00:00:00.000Z',
        relation: { kind: 'blocks', toTaskId: 'r-1' },
      }),
    );
  });
});
