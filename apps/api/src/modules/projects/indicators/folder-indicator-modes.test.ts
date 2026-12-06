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
  predicate: ConditionPredicate,
  stageIndex: FolderStageIndex,
): boolean {
  if (predicate.kind !== 'result_issued' || !row.typeId || !row.stageId) return true;
  const info = stageIndex.stages.get(row.typeId)?.get(row.stageId);
  if (!info) return false;
  const hasMark = [...(stageIndex.stages.get(row.typeId)?.values() ?? [])].some(
    (s) => s.resultIssued,
  );
  return hasMark
    ? info.resultIssued || (info.systemState === 'closed' && info.outcome === 'success')
    : info.systemState === 'closed' && info.outcome === 'success';
}

function makeCtx(
  tasks: FolderIndicatorTaskSource[],
  registryRows: Map<string, FolderIndicatorRegistrySource[]> = new Map(),
): FolderIndicatorEvalContext {
  const stageFlags = buildStageFlagIndex([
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
  const stages = new Map([
    [
      TYPE_DEV,
      new Map([
        [ST_WORK, { systemState: 'active', outcome: null, resultIssued: false }],
        [ST_ISSUED, { systemState: 'active', outcome: null, resultIssued: true }],
      ]),
    ],
    [
      TYPE_CHG,
      new Map([
        [ST_CHG_WORK, { systemState: 'active', outcome: null, resultIssued: false }],
        [ST_CHG_DONE, { systemState: 'closed', outcome: 'success', resultIssued: false }],
      ]),
    ],
  ]);
  const defs = new Map<string, Pick<CustomFieldDefinition, 'id' | 'type' | 'settings'>>([
    [CF_TEXT, { id: CF_TEXT, type: 'text', settings: {} }],
  ]);
  return {
    tasks,
    registryRows,
    stageFlags,
    stageIndex: { stages },
    stageMeta: new Map([
      [ST_WORK, { name: 'В работе', color: 'blue' }],
      [ST_ISSUED, { name: 'Выдано', color: 'green' }],
    ]),
    defs,
    predicatePasses: (row, pred, idx) => predicateStub(row, pred, idx),
  };
}

function makeTask(
  overrides: Partial<FolderIndicatorTaskSource> & { id: string; number: number },
): FolderIndicatorTaskSource {
  const now = new Date('2026-12-01T10:00:00.000Z');
  return {
    title: `Задача ${overrides.number}`,
    typeId: TYPE_DEV,
    stageId: ST_WORK,
    systemState: 'active',
    assigneeId: '70000000-0000-4000-8000-000000000001',
    deadline: null,
    createdAt: now,
    updatedAt: now,
    stateChangedAt: now,
    customFields: {},
    ...overrides,
  };
}

describe('evaluateFolderIndicator — сводки, реестры и режимы (#865)', () => {
  it('сводка ratio «прошли N из M» по 30 задачам одного типа', () => {
    const tasks = Array.from({ length: 30 }, (_, i) =>
      makeTask({
        id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
        number: i + 1,
        typeId: TYPE_CHG,
        stageId: i < 12 ? ST_CHG_DONE : ST_CHG_WORK,
        systemState: i < 12 ? 'closed' : 'active',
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
      v: 12,
      matched: 12,
      total: 30,
    });
  });

  it('сводка all: пустая выборка → v=null (не вакуумная истина), непустая → true/false', () => {
    const allDef: FolderIndicatorDef = {
      id: IND_ID,
      kind: 'summary',
      name: 'Все выданы',
      showInTree: false,
      source: { kind: 'folder_tasks', typeIds: [TYPE_DEV] },
      where: [],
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

  it('указатель на последнюю строку реестра в папке извлекает значение колонки', () => {
    const regRows = new Map<string, FolderIndicatorRegistrySource[]>([
      [
        REG_ID,
        [
          {
            id: 'r1',
            registryId: REG_ID,
            number: '01-26',
            createdAt: new Date('2026-11-01T10:00:00Z'),
            updatedAt: new Date('2026-11-01T10:00:00Z'),
            customFields: { [CF_TEXT]: 'Запись 1' },
          },
          {
            id: 'r2',
            registryId: REG_ID,
            number: '02-26',
            createdAt: new Date('2026-12-01T10:00:00Z'),
            updatedAt: new Date('2026-12-01T10:00:00Z'),
            customFields: { [CF_TEXT]: 'Запись 2' },
          },
        ],
      ],
    ]);
    const regPointer: FolderIndicatorDef = {
      id: IND_ID,
      kind: 'pointer',
      name: 'Последняя запись',
      showInTree: false,
      source: {
        kind: 'registry_rows',
        registryId: REG_ID,
        order: 'newest',
        extract: { kind: 'field', fieldId: CF_TEXT },
      },
      where: [],
    };
    expect(evaluateFolderIndicator(regPointer, makeCtx([], regRows))).toEqual({
      kind: 'pointer_registry',
      v: 'Запись 2',
      registryId: REG_ID,
      rowId: 'r2',
      rowNumber: '02-26',
    });
  });

  it('покрывает режимы active_only/issued_only/any_non_cancelled, порядки, extract и count/any', () => {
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
      name: 'Показатель',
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
    expect(
      evaluateFolderIndicator(
        {
          id: IND_ID,
          kind: 'summary',
          name: 'Счёт',
          showInTree: false,
          source: { kind: 'folder_tasks', typeIds: [TYPE_DEV] },
          where: [],
          aggregate: { fn: 'count' },
        },
        ctx,
      ),
    ).toEqual({ kind: 'summary_number', v: 2, total: 2 });
    expect(
      evaluateFolderIndicator(
        {
          id: IND_ID,
          kind: 'summary',
          name: 'Есть',
          showInTree: false,
          source: { kind: 'folder_tasks', typeIds: [TYPE_DEV] },
          where: [],
          aggregate: { fn: 'any' },
        },
        ctx,
      ),
    ).toEqual({ kind: 'summary_bool', v: true, total: 2 });
  });
});
