import { describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  Permission,
  projectSchemeCardSchema,
  type ProjectSchemeDocument,
  type WorkflowDocument,
} from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  assertCopySourceSchemeAllowed,
  assertInstanceSchemePassedUnchanged,
  validateProjectSchemeOrThrow,
  type SchemeValidationDeps,
} from './scheme-validation.helpers.js';

const TYPE_PROJ = '00000000-0000-4000-8000-000000000001';
const TASK_TYPE = '00000000-0000-4000-8000-000000000002';
const WF_TASK = '00000000-0000-4000-8000-000000000003';
const ST_1 = '00000000-0000-4000-8000-000000000004';
const ST_2 = '00000000-0000-4000-8000-000000000005';
const TR_1 = '00000000-0000-4000-8000-000000000006';
const FIELD_A = '11111111-1111-4111-8111-111111111111';

/** Создаёт авто-связь между карточками схемы. */
const autoEdge = (from: string, to: string) => ({
  id: 'e1',
  source: { kind: 'card' as const, cardId: from, trigger: 'completed' as const },
  target: { kind: 'card' as const, cardId: to },
  mode: 'auto' as const,
  enabled: true,
});

/** Создаёт базовую карточку схемы проекта для тестов валидации. */
const makeCard = (id: string, areaId: string | null = null) =>
  projectSchemeCardSchema.parse({
    id,
    areaId,
    typeId: TASK_TYPE,
    name: 'Работа',
    title: { kind: 'literal', value: 'Работа' },
    assignee: { kind: 'project_role', role: 'manager' },
    position: { x: 0, y: 0 },
  });

/** Создаёт минимальный документ маршрута проекта. */
function makeWfDoc(): WorkflowDocument {
  const base = { code: null, color: 'info' as const, resultIssued: false };
  return {
    stages: [
      {
        ...base,
        id: ST_1,
        name: 'Старт',
        systemState: 'active',
        outcome: null,
        isInitial: true,
        sortOrder: 0,
      },
      {
        ...base,
        id: ST_2,
        name: 'Финиш',
        systemState: 'done',
        outcome: 'success',
        isInitial: false,
        sortOrder: 1,
      },
    ],
    transitions: [
      { id: TR_1, fromStageId: ST_1, toStageId: ST_2, name: 'Вперёд', rules: [] } as never,
    ],
    actions: [{ id: 'act-1', name: 'Кнопка', stageIds: [ST_1], rules: [] } as never],
  };
}

/** Создаёт базовые зависимости валидатора схемы. */
function makeDeps(overrides: Partial<SchemeValidationDeps> = {}): SchemeValidationDeps {
  const defs = [
    { id: FIELD_A, number: 1, type: 'select', options: [{ id: 'opt-def', label: 'A' }] },
  ];
  const taskType = {
    id: TASK_TYPE,
    category: 'task',
    archivedAt: null,
    workflowId: WF_TASK,
    config: { creation: { excludedProjectTypeIds: [], folderKindId: null } },
  };
  const dictRefs = [
    { id: 'opt-active', isActive: true },
    { id: 'opt-dead', isActive: false },
  ];
  return {
    customFields: { definitions: vi.fn(async () => defs) } as never,
    nodeKinds: {
      list: vi.fn(async () => [{ id: 'kind-1', actions: [{ id: 'fa-1' }] }, { id: 'kind-2' }]),
    } as never,
    catalog: {
      canUseTaskTypeInScheme: vi.fn(async () => true),
      typeById: vi.fn(async () => taskType),
      liveStages: vi.fn(async () => [{ id: 'ts-1' }]),
      workflowButtonsOf: vi.fn(async () => ({ transitionIds: ['tt-1'], actionIds: ['ta-1'] })),
    } as never,
    dictionaries: { itemRefs: vi.fn(async () => dictRefs) } as never,
    ...overrides,
  };
}

describe('scheme-validation.helpers — покрытие веток', () => {
  it('assertCopySourceSchemeAllowed проверяет права, наличие catalog, workflowDoc и авто-вехи', async () => {
    const scheme: ProjectSchemeDocument = {
      areas: [],
      cards: [makeCard('c1')],
      edges: [],
      milestones: [{ id: 'm1', stageId: ST_2, autoApply: true, title: 'Веха' } as never],
    };
    const noPerms = { id: 'u1', permissions: [] };
    const allowTrue = { canUseTaskTypeInScheme: vi.fn(async () => true) } as never;
    const allowFalse = { canUseTaskTypeInScheme: vi.fn(async () => false) } as never;
    const cases: [Parameters<typeof assertCopySourceSchemeAllowed>[0], boolean][] = [
      [
        { actor: { id: 'u1', permissions: [Permission.WORKFLOW_MANAGE] }, sourceScheme: scheme },
        true,
      ],
      [{ actor: noPerms, sourceScheme: scheme }, false],
      [{ actor: noPerms, sourceScheme: scheme, catalog: allowFalse }, false],
      [{ actor: noPerms, sourceScheme: scheme, catalog: allowTrue }, false],
      [
        { actor: noPerms, sourceScheme: scheme, workflowDoc: makeWfDoc(), catalog: allowTrue },
        true,
      ],
    ];
    for (const [arg, ok] of cases) {
      if (ok) await expect(assertCopySourceSchemeAllowed(arg)).resolves.toBeUndefined();
      else await expect(assertCopySourceSchemeAllowed(arg)).rejects.toThrow(DomainException);
    }
  });

  it('validateProjectSchemeOrThrow проверяет доступ без workflow.manage, справочники и ошибки схемы', async () => {
    const scheme: ProjectSchemeDocument = {
      areas: [],
      cards: [makeCard('c1')],
      edges: [],
      milestones: [],
    };
    const deps = makeDeps();
    const folderTree = [
      { id: 'tn-1', kindId: 'kind-1', name: 'Папка', allowedOptionIds: ['opt-active'] },
    ] as never;
    const baseInput = {
      projectTypeId: TYPE_PROJ,
      folderTree: null,
      roles: [],
      workflowDoc: makeWfDoc(),
      scheme,
      actor: { id: 'u1', permissions: [] },
    };

    const problems = await validateProjectSchemeOrThrow(deps, {
      ...baseInput,
      folderTree,
      previousScheme: scheme,
    });
    expect(Array.isArray(problems)).toBe(true);
    expect(deps.catalog?.canUseTaskTypeInScheme).not.toHaveBeenCalled();

    await expect(
      validateProjectSchemeOrThrow(makeDeps({ catalog: undefined }), baseInput),
    ).rejects.toThrow(DomainException);
    await expect(
      validateProjectSchemeOrThrow(
        makeDeps({ catalog: { canUseTaskTypeInScheme: vi.fn(async () => false) } as never }),
        baseInput,
      ),
    ).rejects.toThrow(DomainException);

    const bad: ProjectSchemeDocument = {
      areas: [],
      cards: [makeCard('c1')],
      edges: [autoEdge('missing', 'c1')],
      milestones: [],
    };
    await expect(
      validateProjectSchemeOrThrow(deps, { ...baseInput, actor: undefined, scheme: bad }),
    ).rejects.toMatchObject({
      code: ErrorCode.PROJECT_SCHEME_INVALID,
    });
  });

  it('assertInstanceSchemePassedUnchanged защищает сработавшие карточки, области, связи и пройденные карточки', () => {
    const a1 = {
      id: 'a1',
      treeNodeId: 'tn-1',
      condition: null,
      position: { x: 0, y: 0 },
      collapsed: false,
    };
    const base: ProjectSchemeDocument = {
      areas: [a1],
      cards: [makeCard('c1', 'a1'), makeCard('c2')],
      edges: [autoEdge('c1', 'c2')],
      milestones: [],
    };
    const [c1, c2] = base.cards as [ReturnType<typeof makeCard>, ReturnType<typeof makeCard>];
    const [e1] = base.edges;
    const okVisual = {
      ...base,
      cards: [c1, { ...c2, position: { x: 50, y: 50 }, enabled: false }],
    };
    const mutations: [ProjectSchemeDocument, string[], string[], string[], boolean][] = [
      [{ ...base, cards: [c2] }, ['c1'], [], [], true],
      [{ ...base, cards: [{ ...c1, createdBy: 'human' }, c2] }, ['c1'], [], [], true],
      [{ ...base, areas: [{ ...a1, treeNodeId: 'tn-2' }] }, ['c1'], [], [], true],
      [{ ...base, edges: [] }, [], [], ['e1'], true],
      [{ ...base, edges: [{ ...e1!, mode: 'by_button' } as never] }, [], [], ['e1'], true],
      [{ ...base, edges: [{ ...e1!, enabled: false }] }, [], [], ['e1'], false],
      [{ ...base, cards: [c1] }, [], ['c2'], [], true],
      [{ ...base, cards: [c1, { ...c2, name: 'Другое' }] }, [], ['c2'], [], true],
      [okVisual, [], ['c2'], [], false],
    ];
    for (const [next, firedCardIds, completedCardIds, firedEdgeIds, fail] of mutations) {
      const run = () =>
        assertInstanceSchemePassedUnchanged({
          previous: base,
          next,
          firedCardIds,
          completedCardIds,
          firedEdgeIds,
        });
      if (fail) expect(run).toThrow(DomainException);
      else expect(run).not.toThrow();
    }
  });
});
