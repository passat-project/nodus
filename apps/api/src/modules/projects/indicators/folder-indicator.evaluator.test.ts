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
const TYPE_OTHER = '10000000-0000-4000-8000-000000000003';
const WF_DEV = '20000000-0000-4000-8000-000000000001';
const WF_CHG = '20000000-0000-4000-8000-000000000002';

const ST_WORK = '30000000-0000-4000-8000-000000000001';
const ST_ISSUED = '30000000-0000-4000-8000-000000000002';
const ST_AFTER_ISSUED = '30000000-0000-4000-8000-000000000003';
const ST_CANCELLED = '30000000-0000-4000-8000-000000000004';
const ST_CHG_WORK = '30000000-0000-4000-8000-000000000005';
const ST_CHG_DONE = '30000000-0000-4000-8000-000000000006';

const REG_ID = '40000000-0000-4000-8000-000000000001';
const CF_TEXT = '50000000-0000-4000-8000-000000000001';
const IND_ID = '60000000-0000-4000-8000-000000000001';

/** Локальный стаб предикатов для модульного теста без cross-module импорта workflows. */
function testPredicatePasses(
  row: FolderPredicateRow,
  predicate: ConditionPredicate,
  stageIndex: FolderStageIndex,
): boolean {
  if (predicate.kind === 'result_issued') {
    if (!row.typeId || !row.stageId) return false;
    const info = stageIndex.stages.get(row.typeId)?.get(row.stageId);
    if (!info) return false;
    const stagesOfType = [...(stageIndex.stages.get(row.typeId)?.values() ?? [])];
    const hasMark = stagesOfType.some((s) => s.resultIssued);
    if (!hasMark) return info.systemState === 'closed' && info.outcome === 'success';
    return info.resultIssued || (info.systemState === 'closed' && info.outcome === 'success');
  }
  if (predicate.kind === 'stage_is') {
    return row.stageId === predicate.stageId;
  }
  return true;
}

function makeContext(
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
      id: ST_AFTER_ISSUED,
      workflowId: WF_DEV,
      sortOrder: 3,
      systemState: 'closed',
      outcome: 'success',
      resultIssued: false,
    },
    {
      id: ST_CANCELLED,
      workflowId: WF_DEV,
      sortOrder: 4,
      systemState: 'closed',
      outcome: 'cancelled',
      resultIssued: false,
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
        [ST_AFTER_ISSUED, { systemState: 'closed', outcome: 'success', resultIssued: false }],
        [ST_CANCELLED, { systemState: 'closed', outcome: 'cancelled', resultIssued: false }],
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
  const stageMeta = new Map([
    [ST_WORK, { name: 'В работе', color: 'blue' }],
    [ST_ISSUED, { name: 'Выдано', color: 'green' }],
    [ST_AFTER_ISSUED, { name: 'Принято', color: 'green' }],
    [ST_CANCELLED, { name: 'Отменено', color: 'slate' }],
    [ST_CHG_WORK, { name: 'Правка', color: 'amber' }],
    [ST_CHG_DONE, { name: 'Завершено', color: 'green' }],
  ]);
  const defs = new Map<string, Pick<CustomFieldDefinition, 'id' | 'type' | 'settings'>>([
    [CF_TEXT, { id: CF_TEXT, type: 'text', settings: {} }],
  ]);
  return {
    tasks,
    registryRows,
    stageFlags,
    stageIndex: { stages },
    stageMeta,
    defs,
    predicatePasses: (row, predicate, idx) => testPredicatePasses(row, predicate, idx),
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

describe('evaluateFolderIndicator (#865, ADR-0042)', () => {
  const mainWorkDef: FolderIndicatorDef = {
    id: IND_ID,
    kind: 'pointer',
    name: 'Главная задача',
    showInTree: true,
    source: {
      kind: 'folder_tasks',
      typeIds: [TYPE_DEV, TYPE_CHG],
      mode: 'active_or_issued',
      order: 'newest',
      extract: { kind: 'stage' },
    },
    where: [],
  };

  it('пустая папка или чужой тип задач → null («работ нет»)', () => {
    expect(evaluateFolderIndicator(mainWorkDef, makeContext([]))).toBeNull();
    expect(
      evaluateFolderIndicator(
        mainWorkDef,
        makeContext([makeTask({ id: 'a1', number: 1, typeId: TYPE_OTHER })]),
      ),
    ).toBeNull();
  });

  it('главная работа: активная приоритетнее выданной, при двух активных — самая новая и extraCount=1', () => {
    const issued = makeTask({
      id: 't1',
      number: 1,
      stageId: ST_ISSUED,
      createdAt: new Date('2026-11-01T10:00:00Z'),
    });
    const active1 = makeTask({
      id: 't2',
      number: 2,
      typeId: TYPE_CHG,
      stageId: ST_CHG_WORK,
      createdAt: new Date('2026-11-10T10:00:00Z'),
    });
    const active2 = makeTask({
      id: 't3',
      number: 3,
      typeId: TYPE_CHG,
      stageId: ST_CHG_WORK,
      createdAt: new Date('2026-11-20T10:00:00Z'),
    });
    const cancelled = makeTask({
      id: 't4',
      number: 4,
      stageId: ST_CANCELLED,
      systemState: 'closed',
      createdAt: new Date('2026-12-05T10:00:00Z'),
    });
    expect(
      evaluateFolderIndicator(mainWorkDef, makeContext([issued, active1, active2, cancelled])),
    ).toMatchObject({
      kind: 'pointer_task',
      taskId: 't3',
      stageId: ST_CHG_WORK,
      stageName: 'Правка',
      extraCount: 1,
      resultIssued: false,
    });
  });

  it('если активных нет — выбирается последняя выданная (включая стадию ПОСЛЕ отметки resultIssued)', () => {
    const issued1 = makeTask({
      id: 't1',
      number: 1,
      stageId: ST_ISSUED,
      createdAt: new Date('2026-11-01T10:00:00Z'),
    });
    const afterIssued = makeTask({
      id: 't2',
      number: 2,
      stageId: ST_AFTER_ISSUED,
      systemState: 'closed',
      createdAt: new Date('2026-11-15T10:00:00Z'),
    });
    expect(evaluateFolderIndicator(mainWorkDef, makeContext([issued1, afterIssued]))).toMatchObject(
      {
        kind: 'pointer_task',
        taskId: 't2',
        stageId: ST_AFTER_ISSUED,
        resultIssued: true,
        extraCount: 1,
      },
    );
  });

  it('три задачи с разными сроками: nearest_deadline выбирает ближайшую, newest — последнюю созданную', () => {
    const tasks = [
      makeTask({
        id: 't1',
        number: 1,
        createdAt: new Date('2026-11-01T10:00:00Z'),
        deadline: new Date('2026-12-20T00:00:00Z'),
      }),
      makeTask({
        id: 't2',
        number: 2,
        createdAt: new Date('2026-11-05T10:00:00Z'),
        deadline: new Date('2026-12-08T00:00:00Z'),
      }),
      makeTask({
        id: 't3',
        number: 3,
        createdAt: new Date('2026-11-10T10:00:00Z'),
        deadline: new Date('2026-12-30T00:00:00Z'),
      }),
    ];
    const nearestDef: FolderIndicatorDef = {
      ...mainWorkDef,
      source: { ...mainWorkDef.source, order: 'nearest_deadline' } as Extract<
        FolderIndicatorDef,
        { kind: 'pointer' }
      >['source'],
    };
    expect(evaluateFolderIndicator(nearestDef, makeContext(tasks))).toMatchObject({
      kind: 'pointer_task',
      taskId: 't2',
    });
    expect(evaluateFolderIndicator(mainWorkDef, makeContext(tasks))).toMatchObject({
      kind: 'pointer_task',
      taskId: 't3',
    });
  });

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
    expect(evaluateFolderIndicator(ratioDef, makeContext(tasks))).toEqual({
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
    expect(evaluateFolderIndicator(allDef, makeContext([]))).toEqual({
      kind: 'summary_bool',
      v: null,
      total: 0,
    });
    expect(
      evaluateFolderIndicator(
        allDef,
        makeContext([makeTask({ id: 't1', number: 1, stageId: ST_ISSUED })]),
      ),
    ).toEqual({ kind: 'summary_bool', v: true, total: 1 });
    expect(
      evaluateFolderIndicator(
        allDef,
        makeContext([makeTask({ id: 't1', number: 1, stageId: ST_WORK })]),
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
    expect(evaluateFolderIndicator(regPointer, makeContext([], regRows))).toEqual({
      kind: 'pointer_registry',
      v: 'Запись 2',
      registryId: REG_ID,
      rowId: 'r2',
      rowNumber: '02-26',
    });
  });
});
