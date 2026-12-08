import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission, type ProjectSchemeDocument } from '@nodus/contracts';

import { buildSchemeDepartmentPickOptions } from './project-scheme-buttons-dept.helpers.js';
import { executePerPickSchemeCard } from './project-scheme-buttons-exec.helpers.js';
import {
  buildSchemeAreaPickOptions,
  resolveFolderRecipientUserId,
} from './project-scheme-buttons-picks.helpers.js';
import { assertNoRestrictedAutoMilestonesAdded } from './scheme-instance.helpers.js';
import {
  assertCopySourceSchemeAllowed,
  validateProjectSchemeOrThrow,
} from './scheme-validation.helpers.js';

const P1 = '00000000-0000-4000-8000-000000000001';
const PT1 = '00000000-0000-4000-8000-000000000002';
const S1 = '00000000-0000-4000-8000-000000000010';
const S2 = '00000000-0000-4000-8000-000000000011';
const TR1 = '00000000-0000-4000-8000-000000000020';
const T_NORM = '00000000-0000-4000-8000-000000000030';
const T_REST = '00000000-0000-4000-8000-000000000031';
const U_MGR = '00000000-0000-4000-8000-000000000040';
const U_OK = '00000000-0000-4000-8000-000000000041';
const U_INACTIVE = '00000000-0000-4000-8000-000000000042';
const D1 = '00000000-0000-4000-8000-000000000050';
const F1 = '00000000-0000-4000-8000-000000000060';
const CF1 = '00000000-0000-4000-8000-000000000070';

const AREA_A1 = {
  id: 'a1',
  treeNodeId: 'tn1',
  condition: null,
  position: { x: 0, y: 0 },
  collapsed: false,
};
const EDGE_BTN = {
  id: 'e1',
  source: { kind: 'project_action' as const, actionId: TR1 },
  target: { kind: 'card' as const, cardId: 'c1' },
  mode: 'by_button' as const,
  enabled: true,
};
const EMPTY_SCHEME: ProjectSchemeDocument = { areas: [], cards: [], edges: [], milestones: [] };
const STAGES_CLOSED = [
  { id: S1, systemState: 'active' },
  { id: S2, systemState: 'closed' },
];
const OPEN_TR = [{ id: TR1, toStageId: S2, rules: { conditions: [], validators: [], steps: [] } }];

/** Создаёт базовую карточку работы схемы для security-тестов. */
function makeCard(id: string, typeId: string, areaId: string | null = null, enabled = true) {
  return {
    id,
    areaId,
    typeId,
    name: `Card ${id}`,
    title: { kind: 'literal' as const, value: id },
    description: null,
    fields: [],
    deadline: { kind: 'none' as const },
    assignee: { kind: 'project_role' as const, role: 'manager' as const },
    createdBy: 'scheme' as const,
    quantity: { kind: 'single' as const },
    place: 'area_folder' as const,
    joinMode: 'all' as const,
    condition: null,
    enabled,
    position: { x: 0, y: 0 },
    portsCollapsed: false,
  };
}

/** Собирает минимальный контекст кнопки схемы. */
function makeBtnCtx(overrides: Record<string, unknown>) {
  return {
    project: { id: P1, visibility: 'open', managerId: U_MGR, folderTreeJson: [] } as never,
    scheme: EMPTY_SCHEME,
    allNodes: [],
    nodesById: new Map(),
    nodesByTreeNodeId: new Map(),
    matchingEdges: [],
    allTasks: [],
    sourceFolder: null,
    sourceTask: null,
    projectValues: {},
    fieldIdByNumber: new Map(),
    optionLabels: new Map(),
    ...overrides,
  } as never;
}

describe('scheme security helpers (Round 6–7)', () => {
  it('assertNoRestrictedAutoMilestonesAdded блокирует правку `area.condition` защищённой авто-вехи', () => {
    const baseScheme: ProjectSchemeDocument = {
      areas: [AREA_A1],
      cards: [makeCard('c1', T_NORM, 'a1')],
      edges: [
        {
          id: 'e1',
          source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
          target: { kind: 'project_transition', transitionId: TR1 },
          mode: 'auto',
          enabled: true,
        },
      ],
      milestones: [{ transitionId: TR1, autoApply: true }],
    };
    const tampered: ProjectSchemeDocument = {
      ...baseScheme,
      areas: [
        {
          ...baseScheme.areas[0]!,
          condition: { kind: 'formula', formula: { kind: 'literal', value: false } },
        },
      ],
    };
    expect(() =>
      assertNoRestrictedAutoMilestonesAdded({
        user: { id: U_MGR, permissions: [Permission.PROJECT_SETUP_MANAGE] },
        previousScheme: baseScheme,
        nextScheme: tampered,
        transitions: OPEN_TR,
        stages: STAGES_CLOSED,
      }),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.FORBIDDEN }));
  });

  it('assertNoRestrictedAutoMilestonesAdded запрещает `project.setup.manage` (не РП) включать авто-веху на идущем проекте', async () => {
    const next: ProjectSchemeDocument = {
      ...EMPTY_SCHEME,
      milestones: [{ transitionId: TR1, autoApply: true }],
    };
    const actor = { id: U_OK, permissions: [Permission.PROJECT_SETUP_MANAGE] };
    expect(() =>
      assertNoRestrictedAutoMilestonesAdded({
        user: actor,
        previousScheme: EMPTY_SCHEME,
        nextScheme: next,
        transitions: OPEN_TR,
        stages: [
          { id: S1, systemState: 'active' },
          { id: S2, systemState: 'active' },
        ],
        canExecuteOpenTransitions: false,
      }),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.FORBIDDEN }));
    await expect(
      assertCopySourceSchemeAllowed({ actor, sourceScheme: next, workflowDoc: null }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });

  it('validateProjectSchemeOrThrow перепроверяет `canUseTaskTypeInScheme` при выключении вышестоящей карточки перед закрытой', async () => {
    const prev: ProjectSchemeDocument = {
      areas: [],
      cards: [makeCard('c_up', T_NORM, null, true), makeCard('c_rest', T_REST, null, true)],
      edges: [
        {
          id: 'e1',
          source: { kind: 'card', cardId: 'c_up', trigger: 'completed' },
          target: { kind: 'card', cardId: 'c_rest' },
          mode: 'auto',
          enabled: true,
        },
      ],
      milestones: [],
    };
    const tampered: ProjectSchemeDocument = {
      ...prev,
      cards: [makeCard('c_up', T_NORM, null, false), makeCard('c_rest', T_REST, null, true)],
    };
    const canUseTaskTypeInScheme = vi.fn(async (typeId: string) => typeId === T_NORM);
    await expect(
      validateProjectSchemeOrThrow(
        {
          customFields: { definitions: vi.fn(async () => []) } as never,
          nodeKinds: { list: vi.fn(async () => []) } as never,
          catalog: { canUseTaskTypeInScheme } as never,
        },
        {
          projectTypeId: PT1,
          folderTree: null,
          roles: [],
          workflowDoc: { stages: [], transitions: [], actions: [] } as never,
          scheme: tampered,
          previousScheme: prev,
          actor: { id: U_MGR, permissions: [] },
        },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    expect(canUseTaskTypeInScheme).toHaveBeenCalledWith(T_REST, expect.anything(), true);
  });

  it('executePerPickSchemeCard и buildSchemeDepartmentPickOptions отсеивают уволенных и внешних руководителей отдела', async () => {
    const profiles = {
      filterActiveUserIds: vi.fn(async (ids: string[]) => ids.filter((id) => id === U_OK)),
      findRefs: vi.fn(async () => [{ id: U_OK, displayName: 'Активный' }]),
    };
    const org = {
      departmentRefs: vi.fn(async () => [{ id: D1, name: 'Отдел 1' }]),
      headsOf: vi.fn(async () => new Map([[D1, U_INACTIVE]])),
    };
    const opts = await buildSchemeDepartmentPickOptions({
      tx: {} as never,
      departmentIds: [D1],
      org: org as never,
      profiles: profiles as never,
      allowedUserIds: new Set([U_OK]),
    });
    expect(opts[0]?.assignee).toBeNull();

    const engine = { createWorkForCardInTx: vi.fn(async () => 't-new') };
    await executePerPickSchemeCard(
      {
        participants: {
          rowsOfProject: vi.fn(async () => [{ userId: U_OK, source: 'participant' }]),
        } as never,
        roleResolver: { resolveRoleUserId: vi.fn(async () => U_OK) } as never,
        engine: engine as never,
        profiles: profiles as never,
        org: org as never,
        resolveDefaultAssigneeId: vi.fn(async () => U_OK),
      },
      {} as never,
      makeBtnCtx({ project: { id: P1, visibility: 'secret', managerId: U_OK } }),
      EDGE_BTN,
      {
        ...makeCard('c1', T_NORM),
        quantity: {
          kind: 'per_pick',
          source: 'departments',
          departmentIds: [D1],
          assignToPicked: false,
          untilClosed: false,
          reusePreviousOnRepeat: false,
          recipientField: `cf.${CF1}`,
        },
      } as never,
      { id: U_OK, permissions: [] },
      { kind: 'project', id: P1 },
      null,
      { picks: [D1] },
    );
    expect(engine.createWorkForCardInTx).toHaveBeenCalledWith(
      expect.objectContaining({ overrideAssigneeId: U_OK, extraCustomFields: undefined }),
    );
  });

  it('resolveFolderRecipientUserId и buildSchemeAreaPickOptions отсеивают уволенных и невидимые прошлые выдачи', async () => {
    const folder = { id: F1, parentId: null, kindId: 'k1', treeNodeId: 'tn1', name: 'Папка 1' };
    const ctx = makeBtnCtx({
      scheme: {
        areas: [AREA_A1],
        cards: [makeCard('c1', T_NORM, 'a1')],
        edges: [],
        milestones: [],
      },
      allNodes: [folder],
      nodesById: new Map([[F1, folder]]),
      nodesByTreeNodeId: new Map([['tn1', [folder]]]),
      allTasks: [
        {
          id: 't-inactive-owner',
          nodeId: F1,
          outcome: null,
          assigneeId: U_INACTIVE,
          originCardId: 'c1',
          originStepId: 'edge:e1',
          originValueKey: `src:${F1}`,
          systemState: 'closed',
        },
      ],
      sourceFolder: { id: 'f-src', parentId: null, kindId: 'k1', treeNodeId: 'tn0', name: 'Src' },
    });
    const recipient = await resolveFolderRecipientUserId({
      ctx,
      folder: folder as never,
      card: makeCard('c1', T_NORM, 'a1') as never,
      resolveRole: async () => null,
      participants: { rowsOfProject: vi.fn(async () => []) } as never,
      profiles: { filterActiveUserIds: vi.fn(async () => [U_MGR]) } as never,
      visibleTaskIds: new Set(['t-inactive-owner']),
      activeUserIds: new Set([U_OK]),
      allowedUserIds: null,
    });
    expect(recipient).toBe(U_MGR);

    const opts = await buildSchemeAreaPickOptions({
      tx: {} as never,
      ctx,
      edge: EDGE_BTN,
      card: {
        ...makeCard('c1', T_NORM, 'a1'),
        quantity: {
          kind: 'per_pick',
          source: 'scheme_areas',
          areaIds: ['a1'],
          defaultAreaIds: [],
          assignToPicked: true,
          untilClosed: false,
          reusePreviousOnRepeat: true,
        },
      } as never,
      sourceRecordId: 'src',
      actor: { id: U_OK, permissions: [] },
      roleResolver: { resolveRoleUserId: vi.fn(async () => null) } as never,
      participants: { rowsOfProject: vi.fn(async () => []) } as never,
      profiles: {
        filterActiveUserIds: vi.fn(async (ids: string[]) => ids.filter((id) => id === U_MGR)),
        findRefs: vi.fn(async () => [{ id: U_MGR, displayName: 'РП' }]),
      } as never,
      // Предыдущая выдача `t-inactive-owner` не видна актору -> `defaultChecked` должен остаться false.
      taskRefs: { visibleForMany: vi.fn(async () => new Set<string>()) } as never,
    });
    expect(opts[0]?.defaultChecked).toBe(false);
    expect(opts[0]?.assignee?.id).toBe(U_MGR);
  });
});
