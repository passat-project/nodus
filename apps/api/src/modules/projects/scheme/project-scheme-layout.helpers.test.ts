import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser, type ProjectSchemeDocument } from '@nodus/contracts';

import {
  runSaveInstanceSchemeLayout,
  runSaveTypeSchemeLayout,
} from './project-scheme-layout.helpers.js';

const USER_MANAGER: AuthUser = {
  id: '00000000-0000-4000-8000-000000000010',
  email: 'pm@nodus.local',
  fullName: 'Руководитель',
  role: 'employee',
  permissions: [],
};

const USER_STRANGER: AuthUser = {
  id: '00000000-0000-4000-8000-000000000099',
  email: 'other@nodus.local',
  fullName: 'Коллега',
  role: 'employee',
  permissions: [],
};

const USER_SETUP: AuthUser = {
  id: '00000000-0000-4000-8000-000000000020',
  email: 'setup@nodus.local',
  fullName: 'Настройщик',
  role: 'admin',
  permissions: [Permission.PROJECT_SETUP_MANAGE],
};

const sampleScheme = (): ProjectSchemeDocument => ({
  areas: [
    {
      id: 'a1',
      treeNodeId: 'tn-1',
      condition: null,
      collapsed: false,
      position: { x: 100, y: 100 },
      width: 288,
      height: 180,
    },
  ],
  cards: [
    {
      id: 'c1',
      areaId: 'a1',
      typeId: '00000000-0000-4000-8000-000000000001',
      name: 'КЖ',
      title: { kind: 'literal', value: 'КЖ' },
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
      portsCollapsed: true,
      position: { x: 24, y: 60 },
    },
  ],
  edges: [],
  milestones: [],
});

const txRunner = {
  run: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn({}),
};

describe('project-scheme-layout.helpers (#1376)', () => {
  it('runSaveTypeSchemeLayout мержит только визуальные поля под локом и эмитит TYPE_CHANGED', async () => {
    const updateSchemeLayout = vi.fn().mockResolvedValue(true);
    const emit = vi.fn().mockResolvedValue(undefined);
    const lockForms = vi.fn().mockResolvedValue(undefined);

    const res = await runSaveTypeSchemeLayout(
      {
        txRunner: txRunner as never,
        types: {
          lockForms,
          findById: vi.fn().mockResolvedValue({ id: 'type-1', scheme: sampleScheme() }),
          updateSchemeLayout,
        } as never,
        eventBus: { emit } as never,
      },
      USER_SETUP,
      'type-1',
      {
        areas: { a1: { position: { x: 250, y: 180 }, collapsed: true } },
        cards: { c1: { position: { x: 40, y: 90 } } },
        edges: {},
      },
    );

    expect(lockForms).toHaveBeenCalledTimes(1);
    expect(res.scheme.areas[0]).toMatchObject({ position: { x: 250, y: 180 }, collapsed: true });
    expect(res.scheme.cards[0]).toMatchObject({ areaId: 'a1', position: { x: 40, y: 90 } });
    expect(updateSchemeLayout).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it('runSaveTypeSchemeLayout бросает 404 для несуществующего типа', async () => {
    await expect(
      runSaveTypeSchemeLayout(
        {
          txRunner: txRunner as never,
          types: {
            lockForms: vi.fn().mockResolvedValue(undefined),
            findById: vi.fn().mockResolvedValue(null),
            updateSchemeLayout: vi.fn(),
          } as never,
          eventBus: { emit: vi.fn() } as never,
        },
        USER_SETUP,
        'missing',
        { areas: {}, cards: {}, edges: {} },
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('runSaveInstanceSchemeLayout проверяет права (РП или project.setup.manage) и обновляет schemeJson без истории', async () => {
    const projectRow = {
      id: 'proj-1',
      managerId: USER_MANAGER.id,
      visibility: 'open',
      archivedAt: null,
      schemeJson: sampleScheme(),
    };
    const update = vi.fn().mockResolvedValue(undefined);
    const deps = {
      txRunner: txRunner as never,
      projectsService: { assertVisible: vi.fn().mockResolvedValue(projectRow) } as never,
      projects: {
        lockForUpdate: vi.fn().mockResolvedValue(true),
        findById: vi.fn().mockResolvedValue(projectRow),
        update,
      } as never,
      participants: { isParticipant: vi.fn().mockResolvedValue(true) } as never,
    };

    // Посторонний сотрудник без прав получает 403.
    await expect(
      runSaveInstanceSchemeLayout(deps, USER_STRANGER, 'proj-1', {
        areas: {},
        cards: { c1: { position: { x: 10, y: 10 } } },
        edges: {},
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // Руководитель проекта сохраняет раскладку без причины.
    const res = await runSaveInstanceSchemeLayout(deps, USER_MANAGER, 'proj-1', {
      areas: {},
      cards: { c1: { position: { x: 77, y: 88 } } },
      edges: {},
    });
    expect(res.scheme.cards[0]?.position).toEqual({ x: 77, y: 88 });
    expect(update).toHaveBeenCalledTimes(1);
  });
});
