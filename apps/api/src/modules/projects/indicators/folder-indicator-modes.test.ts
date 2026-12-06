import { describe, expect, it } from 'vitest';
import type {
  ConditionPredicate,
  CustomFieldDefinition,
  FolderIndicatorDef,
} from '@nodus/contracts';

import { buildStageFlagIndex } from '../../../core/lists/stage-flag-index.js';
import type { FolderIndicatorRegistrySource } from '../../registries/ports/registry-formula-values.port.js';
import type { FolderIndicatorTaskSource } from '../../tasks/ports/task-formula-values.port.js';
import type {
  FolderPredicateRow,
  FolderStageIndex,
  FolderStageInfo,
} from '../../workflows/ports/folder-workflow-bridge.port.js';
import {
  evaluateFolderIndicator,
  type FolderIndicatorEvalContext,
} from './folder-indicator.evaluator.js';

const TYPE_DEV = '10000000-0000-4000-8000-000000000001';
const TYPE_CHG = '10000000-0000-4000-8000-000000000002';
const WF_DEV = '20000000-0000-4000-8000-000000000001';
const WF_CHG = '20000000-0000-4000-8000-000000000002';
const ST_WORK = '30000000-0000-4000-8000-000000000001';
const ST_ISSUED = '30000000-0000-4000-8000-000000000002';
const ST_CHG_WORK = '30000000-0000-4000-8000-000000000005';
const ST_CHG_DONE = '30000000-0000-4000-8000-000000000006';
const REG_ID = '40000000-0000-4000-8000-000000000001';
const CF_TEXT = '50000000-0000-4000-8000-000000000001';
const IND_ID = '60000000-0000-4000-8000-000000000001';

function predicateStub(
  row: FolderPredicateRow,
  pred: ConditionPredicate,
  idx: FolderStageIndex,
): boolean {
  if (pred.kind !== 'result_issued' || !row.typeId || !row.stageId) return true;
  const info = idx.stages.get(row.typeId)?.get(row.stageId);
  if (!info) return false;
  const hasMark = [...(idx.stages.get(row.typeId)?.values() ?? [])].some((s) => s.resultIssued);
  return hasMark
    ? info.resultIssued || (info.systemState === 'closed' && info.outcome === 'success')
    : info.systemState === 'closed' && info.outcome === 'success';
}

const STAGE_FLAGS = buildStageFlagIndex([
  {
    id: ST_WORK,
    workflowId: WF_DEV,
    sortOrder: 1,
    systemState: 'active',
    outcome: null,
    resultIssued: false,
  },
  {
    id: ST_ISSUED,
    workflowId: WF_DEV,
    sortOrder: 2,
    systemState: 'active',
    outcome: null,
    resultIssued: true,
  },
  {
    id: ST_CHG_WORK,
    workflowId: WF_CHG,
    sortOrder: 1,
    systemState: 'active',
    outcome: null,
    resultIssued: false,
  },
  {
    id: ST_CHG_DONE,
    workflowId: WF_CHG,
    sortOrder: 2,
    systemState: 'closed',
    outcome: 'success',
    resultIssued: false,
  },
]);

const STAGE_INDEX: FolderStageIndex = {
  stages: new Map<string, ReadonlyMap<string, FolderStageInfo>>([
    [
      TYPE_DEV,
      new Map<string, FolderStageInfo>([
        [ST_WORK, { systemState: 'active', outcome: null, resultIssued: false }],
        [ST_ISSUED, { systemState: 'active', outcome: null, resultIssued: true }],
      ]),
    ],
    [
      TYPE_CHG,
      new Map<string, FolderStageInfo>([
        [ST_CHG_WORK, { systemState: 'active', outcome: null, resultIssued: false }],
        [ST_CHG_DONE, { systemState: 'closed', outcome: 'success', resultIssued: false }],
      ]),
    ],
  ]),
};

const DEFS = new Map<string, Pick<CustomFieldDefinition, 'id' | 'type' | 'settings'>>([
  [CF_TEXT, { id: CF_TEXT, type: 'text', settings: {} }],
]);

const makeCtx = (
  tasks: FolderIndicatorTaskSource[],
  registryRows: Map<string, FolderIndicatorRegistrySource[]> = new Map(),
): FolderIndicatorEvalContext => ({
  tasks,
  registryRows,
  stageFlags: STAGE_FLAGS,
  stageIndex: STAGE_INDEX,
  stageMeta: new Map([
    [ST_WORK, { name: 'В работе', color: 'info' }],
    [ST_ISSUED, { name: 'Выдано', color: 'success' }],
  ]),
  defs: DEFS,
  predicatePasses: predicateStub,
});

const makeTask = (
  o: Partial<FolderIndicatorTaskSource> & { id: string; number: number },
): FolderIndicatorTaskSource => {
  const now = new Date('2026-12-01T10:00:00.000Z');
  return {
    title: `Задача ${o.number}`,
    typeId: TYPE_DEV,
    stageId: ST_WORK,
    systemState: 'active',
    assigneeId: '70000000-0000-4000-8000-000000000001',
    deadline: null,
    createdAt: now,
    updatedAt: now,
    stateChangedAt: now,
    customFields: {},
    ...o,
  };
};

describe('evaluateFolderIndicator — сводки, реестры и режимы (#865)', () => {
  it('сводка ratio «прошли N из M» и all (пустая → null)', () => {
    const tasks = Array.from({ length: 10 }, (_, i) =>
      makeTask({
        id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
        number: i + 1,
        typeId: TYPE_CHG,
        stageId: i < 4 ? ST_CHG_DONE : ST_CHG_WORK,
        systemState: i < 4 ? 'closed' : 'active',
      }),
    );
    const ratioDef: FolderIndicatorDef = {
      id: IND_ID,
      kind: 'summary',
      name: 'Прогресс',
      showInTree: true,
      source: { kind: 'folder_tasks', typeIds: [TYPE_CHG] },
      where: [],
      aggregate: { fn: 'ratio', match: [{ kind: 'result_issued' }] },
    };
    expect(evaluateFolderIndicator(ratioDef, makeCtx(tasks))).toEqual({
      kind: 'summary_ratio',
      v: 4,
      matched: 4,
      total: 10,
    });

    const allDef: FolderIndicatorDef = {
      ...ratioDef,
      source: { kind: 'folder_tasks', typeIds: [TYPE_DEV] },
      aggregate: { fn: 'all', match: [{ kind: 'result_issued' }] },
    };
    expect(evaluateFolderIndicator(allDef, makeCtx([]))).toEqual({
      kind: 'summary_bool',
      v: null,
      total: 0,
    });
    expect(
      evaluateFolderIndicator(
        allDef,
        makeCtx([makeTask({ id: 't1', number: 1, stageId: ST_ISSUED })]),
      ),
    ).toEqual({ kind: 'summary_bool', v: true, total: 1 });
    expect(
      evaluateFolderIndicator(
        allDef,
        makeCtx([makeTask({ id: 't1', number: 1, stageId: ST_WORK })]),
      ),
    ).toEqual({ kind: 'summary_bool', v: false, total: 1 });
  });

  it('указатель реестра, режимы active_only/issued_only/any_non_cancelled, порядки, extract и count/any', () => {
    const regRows = new Map<string, FolderIndicatorRegistrySource[]>([
      [
        REG_ID,
        [
          {
            id: 'r1',
            registryId: REG_ID,
            number: '01',
            createdAt: new Date('2026-11-01T10:00:00Z'),
            updatedAt: new Date('2026-11-01T10:00:00Z'),
            customFields: { [CF_TEXT]: 'Запись 1' },
          },
          {
            id: 'r2',
            registryId: REG_ID,
            number: '02',
            createdAt: new Date('2026-12-01T10:00:00Z'),
            updatedAt: new Date('2026-12-01T10:00:00Z'),
            customFields: { [CF_TEXT]: 'Запись 2' },
          },
        ],
      ],
    ]);
    const regPtr: FolderIndicatorDef = {
      id: IND_ID,
      kind: 'pointer',
      name: 'Запись',
      showInTree: false,
      source: {
        kind: 'registry_rows',
        registryId: REG_ID,
        order: 'newest',
        extract: { kind: 'field', fieldId: CF_TEXT },
      },
      where: [],
    };
    expect(evaluateFolderIndicator(regPtr, makeCtx([], regRows))).toEqual({
      kind: 'pointer_registry',
      v: 'Запись 2',
      registryId: REG_ID,
      rowId: 'r2',
      rowNumber: '02',
    });

    const t1 = makeTask({
      id: 't1',
      number: 1,
      stageId: ST_WORK,
      deadline: new Date('2026-12-10T00:00:00Z'),
      createdAt: new Date('2026-11-01T10:00:00Z'),
      updatedAt: new Date('2026-11-05T10:00:00Z'),
      customFields: { [CF_TEXT]: 'Атрибут 1' },
    });
    const t2 = makeTask({
      id: 't2',
      number: 2,
      stageId: ST_ISSUED,
      stateChangedAt: new Date('2026-11-20T10:00:00Z'),
      createdAt: new Date('2026-11-02T10:00:00Z'),
      updatedAt: new Date('2026-11-25T10:00:00Z'),
    });
    const ctx = makeCtx([t1, t2]);
    const mkPtr = (
      mode: 'active_only' | 'issued_only' | 'any_non_cancelled',
      order: 'oldest' | 'latest_issued' | 'latest_updated',
      extract:
        | { kind: 'task_ref' }
        | { kind: 'assignee' }
        | { kind: 'deadline' }
        | { kind: 'field'; fieldId: string },
    ): FolderIndicatorDef => ({
      id: IND_ID,
      kind: 'pointer',
      name: 'П',
      showInTree: false,
      source: { kind: 'folder_tasks', typeIds: [TYPE_DEV], mode, order, extract },
      where: [],
    });

    expect(
      evaluateFolderIndicator(
        mkPtr('active_only', 'oldest', { kind: 'field', fieldId: CF_TEXT }),
        ctx,
      ),
    ).toMatchObject({ v: 'Атрибут 1' });
    expect(
      evaluateFolderIndicator(mkPtr('issued_only', 'latest_issued', { kind: 'task_ref' }), ctx),
    ).toMatchObject({ taskId: 't2' });
    expect(
      evaluateFolderIndicator(
        mkPtr('any_non_cancelled', 'latest_updated', { kind: 'assignee' }),
        ctx,
      ),
    ).toMatchObject({ taskId: 't2' });
    expect(
      evaluateFolderIndicator(mkPtr('active_only', 'oldest', { kind: 'deadline' }), ctx),
    ).toMatchObject({ v: '2026-12-10T00:00:00.000Z' });
    const baseSummary = {
      id: IND_ID,
      kind: 'summary' as const,
      name: 'С',
      showInTree: false,
      source: { kind: 'folder_tasks' as const, typeIds: [TYPE_DEV] },
      where: [],
    };
    expect(evaluateFolderIndicator({ ...baseSummary, aggregate: { fn: 'count' } }, ctx)).toEqual({
      kind: 'summary_number',
      v: 2,
      total: 2,
    });
    expect(evaluateFolderIndicator({ ...baseSummary, aggregate: { fn: 'any' } }, ctx)).toEqual({
      kind: 'summary_bool',
      v: true,
      total: 2,
    });
  });
});
