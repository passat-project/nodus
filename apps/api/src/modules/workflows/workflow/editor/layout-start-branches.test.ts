import { describe, expect, it } from 'vitest';
import {
  ErrorCode,
  type FormulaNode,
  type WorkflowDraftDocument,
  type WorkflowStartBranch,
} from '@nodus/contracts';

import { liveLayout, resolveLayout } from './layout.js';
import { serverChecksOf } from './publish-checks.js';
import { resolveBranchesAndLayout } from './publish.helpers.js';

/** Юнит-тесты раскладки и публикации веток старта (`layout.ts`, `publish.helpers.ts`). */

const S1 = '10000000-0000-4000-8000-000000000001';
const S2 = '10000000-0000-4000-8000-000000000002';
const T1 = '20000000-0000-4000-8000-000000000001';
const B1 = '30000000-0000-4000-8000-000000000001';
const B2 = '30000000-0000-4000-8000-000000000002';

const BOOL_COND: FormulaNode = {
  kind: 'op',
  op: 'lt',
  args: [
    { kind: 'system', source: { kind: 'current_user' }, entity: 'employee', key: 'workRate' },
    { kind: 'literal', value: 1 },
  ],
};

/** Собирает минимальный черновик маршрута для тестов публикации и раскладки. */
function makeDraft(over: Partial<WorkflowDraftDocument> = {}): WorkflowDraftDocument {
  return {
    stages: [
      {
        id: S1,
        code: null,
        name: 'Ожидает',
        color: 'neutral',
        systemState: 'backlog',
        outcome: null,
        isInitial: true,
        sortOrder: 0,
        resultIssued: false,
      },
      {
        id: S2,
        code: null,
        name: 'В работе',
        color: 'neutral',
        systemState: 'active',
        outcome: null,
        isInitial: false,
        sortOrder: 1,
        resultIssued: false,
      },
    ],
    transitions: [
      {
        id: T1,
        code: null,
        name: 'Взять',
        fromStageId: S1,
        toStageId: S2,
        display: 'primary',
        intent: 'action',
        sortOrder: 0,
        rules: {
          conditions: [{ kind: 'role_in', roles: ['assignee'] }],
          validators: [],
          steps: [],
        },
        form: { enabled: false, sections: [] },
      },
    ],
    ...over,
  };
}

describe('layout и publish.helpers: раскладка start и startBranches', () => {
  it('resolveLayout и liveLayout резолвят new:* ветки старта и сохраняют start', () => {
    const resolved = resolveLayout(
      {
        stages: { [S1]: { x: 10, y: 20 } },
        transitions: {},
        start: { x: 5, y: 15 },
        startBranches: { 'new:b1': { labelT: 0.3 }, [B2]: { labelT: 0.8 } },
      },
      { stages: new Map(), transitions: new Map(), startBranches: new Map([['new:b1', B1]]) },
      { stageIds: new Set([S1]), transitionIds: new Set(), branchIds: new Set([B1]) },
    );
    expect(resolved).toEqual({
      stages: { [S1]: { x: 10, y: 20 } },
      transitions: {},
      start: { x: 5, y: 15 },
      startBranches: { [B1]: { labelT: 0.3 } },
    });

    expect(
      resolveLayout(
        { stages: {}, transitions: {}, startBranches: { [B1]: { labelT: 0.5 } } },
        { stages: new Map(), transitions: new Map() },
        { stageIds: new Set(), transitionIds: new Set() },
      ),
    ).toEqual({ stages: {}, transitions: {} });

    expect(
      liveLayout(
        {
          stages: {},
          transitions: {},
          start: { x: 1, y: 2 },
          startBranches: { [B1]: {}, [B2]: {} },
        },
        { stageIds: new Set(), transitionIds: new Set(), branchIds: new Set([B1]) },
      ),
    ).toEqual({ stages: {}, transitions: {}, start: { x: 1, y: 2 }, startBranches: { [B1]: {} } });
  });

  it('resolveBranchesAndLayout перемаппирует new:* ветки и сливает раскладку старта', () => {
    const doc = makeDraft({
      startBranches: [
        {
          id: 'new:b1',
          name: 'Новая',
          toStageId: 'new:s2',
          condition: BOOL_COND,
          formMode: 'shared',
        },
        { id: B2, name: 'Старая', toStageId: S1, condition: BOOL_COND, formMode: 'shared' },
      ],
      layout: {
        stages: { [S1]: { x: 10, y: 10 } },
        transitions: {},
        start: { x: 1, y: 1 },
        startBranches: { 'new:b1': { labelT: 0.25 }, [B2]: { labelT: 0.6 } },
      },
    });
    const stageMap = new Map([['new:s2', S2]]);
    const res = resolveBranchesAndLayout({
      document: doc,
      savedLayout: {
        stages: {},
        transitions: {},
        start: { x: 50, y: 60 },
        startBranches: { [B2]: { labelT: 0.9 }, '00000000-0000-4000-8000-00000000dead': {} },
      },
      savedStartBranches: [],
      created: {
        stages: stageMap,
        transitions: new Map([[T1, T1]]),
        resolve: (id) => stageMap.get(id) ?? id,
      },
    });

    const newBranchId = res.startBranchIds.get('new:b1')!;
    expect(newBranchId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(res.resolvedBranches?.[0]).toMatchObject({ id: newBranchId, toStageId: S2 });
    expect(res.resolvedBranches?.[1]).toMatchObject({ id: B2, toStageId: S1 });
    expect(res.layout.start).toEqual({ x: 50, y: 60 });
    expect(res.layout.startBranches).toEqual({
      [newBranchId]: { labelT: 0.25 },
      [B2]: { labelT: 0.9 },
    });

    const savedBranch: WorkflowStartBranch = {
      id: B1,
      name: 'Сохранённая',
      toStageId: S2,
      condition: BOOL_COND,
      formMode: 'shared',
    };
    const withoutDocBranches = resolveBranchesAndLayout({
      document: makeDraft({ layout: { stages: {}, transitions: {}, start: { x: 2, y: 3 } } }),
      savedLayout: { stages: {}, transitions: {}, startBranches: { [B1]: { labelT: 0.7 } } },
      savedStartBranches: [savedBranch],
      created: { stages: new Map(), transitions: new Map(), resolve: (id) => id },
    });
    expect(withoutDocBranches.resolvedBranches).toBeUndefined();
    expect(withoutDocBranches.layout.start).toEqual({ x: 2, y: 3 });
    expect(withoutDocBranches.layout.startBranches).toEqual({ [B1]: { labelT: 0.7 } });
  });

  it('нормализует form=null при formMode=shared и отклоняет дубли/чужие branch.id в serverChecksOf (#1808)', () => {
    const res = resolveBranchesAndLayout({
      document: makeDraft({
        startBranches: [
          {
            id: B1,
            name: 'Общая с лишней формой',
            toStageId: S2,
            condition: BOOL_COND,
            formMode: 'shared',
            form: {
              fields: [{ key: 'project', label: null, required: false, preset: 'secret-proj' }],
              chips: [],
            },
          },
        ],
      }),
      savedLayout: { stages: {}, transitions: {} },
      savedStartBranches: [],
      created: {
        stages: new Map(),
        transitions: new Map([[T1, T1]]),
        resolve: (id) => id,
      },
    });
    expect(res.resolvedBranches?.[0]?.form).toBeNull();

    const savedStartBranches = [
      {
        id: B1,
        name: 'Существующая',
        toStageId: S2,
        condition: BOOL_COND,
        formMode: 'shared',
        form: null,
      },
    ];
    const loaded = {
      id: 'wf-1',
      stages: [{ id: S1 }, { id: S2 }],
      transitions: [{ id: T1 }],
      actions: [],
    } as never;

    expect(() =>
      serverChecksOf(
        loaded,
        makeDraft({
          startBranches: [
            { id: B1, name: 'А', toStageId: S2, condition: BOOL_COND, formMode: 'shared' },
            { id: B1, name: 'Б', toStageId: S2, condition: BOOL_COND, formMode: 'shared' },
          ],
        }),
        [],
        savedStartBranches,
      ),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.WORKFLOW_INVALID }));

    expect(() =>
      serverChecksOf(
        loaded,
        makeDraft({
          startBranches: [
            { id: B2, name: 'Чужой UUID', toStageId: S2, condition: BOOL_COND, formMode: 'shared' },
          ],
        }),
        [],
        savedStartBranches,
      ),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.WORKFLOW_INVALID }));
  });
});
