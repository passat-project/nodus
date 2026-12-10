import { describe, expect, it, vi } from 'vitest';
import type { ProjectSchemeCard, ProjectSchemeDocument } from '@nodus/contracts';

import { ProjectSchemeEngineService } from './project-scheme-engine.service.js';

const P1 = '11111111-1111-4111-8111-111111111111';
const F1 = '22222222-2222-4222-8222-222222222222';
const TTYPE = '33333333-3333-4333-8333-333333333333';
const MGR = '44444444-4444-4444-8444-444444444444';
const OBS = '55555555-5555-4555-8555-555555555555';
const ROLE_F = '66666666-6666-4666-8666-666666666666';

function card(overrides: Partial<ProjectSchemeCard>): ProjectSchemeCard {
  return {
    id: 'c-1',
    areaId: null,
    typeId: TTYPE,
    name: 'Стартовая работа',
    title: { kind: 'literal', value: 'Работа проекта' },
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

describe('ProjectSchemeEngineService (#38)', () => {
  function makeDeps(
    scheme: ProjectSchemeDocument,
    existingTasks: unknown[] = [],
    stageId = 'st-prep',
  ) {
    const project = {
      id: P1,
      name: 'Проект 1',
      managerId: MGR,
      visibility: 'secret',
      archivedAt: null,
      stageId,
      customFields: {},
      schemeJson: scheme,
    };
    const taskCreator = { create: vi.fn(async () => ({ id: 'created-task-1' })) };
    const eventBus = { emit: vi.fn() };
    const service = new ProjectSchemeEngineService(
      { findById: vi.fn(async () => project) } as never,
      {
        listByProject: vi.fn(async () => [
          {
            id: F1,
            parentId: null,
            treeNodeId: 'tn-1',
            kindId: 'k-1',
            name: 'Папка 1',
            customFields: {},
          },
        ]),
      } as never,
      {
        rowsOfProject: vi.fn(async () => [{ projectId: P1, userId: OBS, source: 'observer' }]),
      } as never,
      { resolveForProject: vi.fn(async () => ({ userId: null, roleName: 'Отдел А' })) } as never,
      eventBus as never,
      taskCreator as never,
      { definitions: vi.fn(async () => []) } as never,
      { projectSchemeTasks: vi.fn(async () => existingTasks) } as never,
      { filterActiveUserIds: vi.fn(async (ids: string[]) => ids) } as never,
    );
    return { service, project, taskCreator, eventBus };
  }

  it('пробрасывает старт сквозь выключенную стартовую карточку (прозрачность #38 п.11)', async () => {
    const scheme: ProjectSchemeDocument = {
      areas: [],
      cards: [
        card({ id: 'c-disabled', enabled: false }),
        card({ id: 'c-next', name: 'Следующая' }),
      ],
      edges: [
        {
          id: 'e-1',
          mode: 'auto',
          source: { kind: 'card', cardId: 'c-disabled', trigger: 'completed' },
          target: { kind: 'card', cardId: 'c-next' },
          enabled: true,
        },
      ],
      milestones: [],
    };
    const { service, taskCreator } = makeDeps(scheme);
    const ids = await service.startForProjectInTx({} as never, P1, MGR);
    expect(ids).toEqual(['created-task-1']);
    expect(taskCreator.create).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        origin: expect.objectContaining({ ownerKind: 'scheme', ownerId: 'c-next' }),
      }),
    );
  });

  it('в секретном проекте observer не становится исполнителем — срабатывает фолбэк на РП с пометкой', async () => {
    const c = card({ id: 'c-obs', assignee: { kind: 'project_role', role: 'observer' } });
    const { service, project, taskCreator } = makeDeps({
      areas: [],
      cards: [c],
      edges: [],
      milestones: [],
    });

    await service.createWorkForCardInTx({
      tx: {} as never,
      project: project as never,
      card: c,
      folder: null,
      allNodes: [],
      creatorId: MGR,
      source: { kind: 'project', id: P1 },
      stepId: 'start',
      valueKey: 'project',
    });

    expect(taskCreator.create).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        assigneeId: MGR,
        description: expect.stringContaining('observer'),
      }),
    );
  });

  it('dedupeMode=open_only позволяет повторно создать задачу после закрытия предыдущей, а always блокирует', async () => {
    const c = card({ id: 'c-btn', assignee: { kind: 'project_type_role', fieldId: ROLE_F } });
    const closedTask = {
      id: 't-old',
      originCardId: 'c-btn',
      originStepId: 'edge:e1',
      originValueKey: 'src:f1',
      systemState: 'closed',
    };
    const { service, project, taskCreator } = makeDeps(
      { areas: [], cards: [c], edges: [], milestones: [] },
      [closedTask],
    );

    const blocked = await service.createWorkForCardInTx({
      tx: {} as never,
      project: project as never,
      card: c,
      folder: null,
      allNodes: [],
      creatorId: MGR,
      source: { kind: 'task', id: 'src' },
      stepId: 'edge:e1',
      valueKey: 'src:f1',
      dedupeMode: 'always',
    });
    expect(blocked).toBeNull();

    const recreated = await service.createWorkForCardInTx({
      tx: {} as never,
      project: project as never,
      card: c,
      folder: null,
      allNodes: [],
      creatorId: MGR,
      source: { kind: 'task', id: 'src' },
      stepId: 'edge:e1',
      valueKey: 'src:f1',
      dedupeMode: 'open_only',
    });
    expect(recreated).toBe('created-task-1');
    expect(taskCreator.create).toHaveBeenCalledTimes(1);
  });

  it('startForFoldersInTx не создаёт задачу со связью от «Проектирования» в «Подготовке», но создаёт её в «Проектировании»', async () => {
    const scheme: ProjectSchemeDocument = {
      areas: [
        {
          id: 'a-1',
          treeNodeId: 'tn-1',
          condition: null,
          collapsed: false,
          position: { x: 0, y: 0 },
        },
      ],
      cards: [card({ id: 'c-design', areaId: 'a-1', name: 'Разработка комплекта' })],
      edges: [
        {
          id: 'e-design',
          mode: 'auto',
          source: { kind: 'project_stage', stageId: 'st-design' },
          target: { kind: 'card', cardId: 'c-design' },
          enabled: true,
        },
      ],
      milestones: [],
    };

    const inPrep = makeDeps(scheme, [], 'st-prep');
    expect(await inPrep.service.startForFoldersInTx({} as never, P1, [F1], MGR)).toEqual([]);
    expect(inPrep.taskCreator.create).not.toHaveBeenCalled();

    const inDesign = makeDeps(scheme, [], 'st-design');
    expect(await inDesign.service.startForFoldersInTx({} as never, P1, [F1], MGR)).toEqual([
      'created-task-1',
    ]);
    expect(inDesign.taskCreator.create).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        origin: expect.objectContaining({
          ownerKind: 'scheme',
          ownerId: 'c-design',
          stepId: 'edge:e-design',
          valueKey: `${F1}:${P1}`,
        }),
      }),
    );
  });
});
