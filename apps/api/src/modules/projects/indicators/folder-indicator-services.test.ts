import { describe, expect, it, vi } from 'vitest';
import {
  PROJECT_EVENTS,
  type AuthUser,
  type FolderIndicatorDef,
  type NodeKind,
} from '@nodus/contracts';

import { buildFolderIndicatorSqlDefs, formatIndicatorForCsv } from './folder-indicator-defs.js';
import { FolderIndicatorHydratorService } from './folder-indicator-hydrator.service.js';
import { FolderIndicatorRecalcService } from './folder-indicator-recalc.service.js';

const KIND_ID = '10000000-0000-4000-8000-000000000001';
const PROJECT_ID = '20000000-0000-4000-8000-000000000001';
const NODE_ID = '30000000-0000-4000-8000-000000000001';
const IND_TASK = '40000000-0000-4000-8000-000000000001';
const IND_REG = '40000000-0000-4000-8000-000000000002';
const REG_ID = '50000000-0000-4000-8000-000000000001';
const STAGE_ID = '60000000-0000-4000-8000-000000000001';
const USER_ID = '70000000-0000-4000-8000-000000000001';
const TASK_ID = '80000000-0000-4000-8000-000000000001';

const ACTOR = { id: USER_ID, permissions: [] } as unknown as AuthUser;

const TASK_IND: FolderIndicatorDef = {
  id: IND_TASK,
  kind: 'pointer',
  name: 'Статус работы',
  showInTree: true,
  source: {
    kind: 'folder_tasks',
    typeIds: [],
    mode: 'active_or_issued',
    order: 'newest',
    extract: { kind: 'stage' },
  },
  where: [],
};

const REG_IND: FolderIndicatorDef = {
  id: IND_REG,
  kind: 'summary',
  name: 'Записей реестра',
  showInTree: false,
  source: { kind: 'registry_rows', registryId: REG_ID },
  where: [],
  aggregate: { fn: 'count' },
};

const KIND = {
  id: KIND_ID,
  name: 'Папка',
  indicators: [TASK_IND, REG_IND],
  actions: [],
} as unknown as NodeKind;

describe('FolderIndicatorHydratorService и folder-indicator-defs (#865)', () => {
  it('гидрирует свежие имя/цвет стадии и исполнителя, и маскирует ограниченный реестр', async () => {
    const hydrator = new FolderIndicatorHydratorService(
      {
        stagesByIds: vi.fn(async () => [
          { id: STAGE_ID, name: 'Новое имя стадии', color: 'emerald' },
        ]),
      } as never,
      { findRefs: vi.fn(async () => [{ id: USER_ID, displayName: 'Иванов И.И.' }]) } as never,
      { canViewRegistry: vi.fn(async () => false) } as never,
      { visibleForMany: vi.fn(async () => new Set([TASK_ID])) } as never,
    );

    const hidden = await hydrator.hiddenIndicatorIds(ACTOR, [KIND]);
    expect(hidden.has(IND_REG)).toBe(true);
    expect(hidden.has(IND_TASK)).toBe(false);

    const hydrated = await hydrator.hydrateMany(
      ACTOR,
      [
        {
          id: NODE_ID,
          kindId: KIND_ID,
          indicatorValues: {
            [IND_TASK]: {
              kind: 'pointer_task',
              v: STAGE_ID,
              taskId: TASK_ID,
              taskNumber: 12,
              taskTitle: 'Задача 12',
              stageId: STAGE_ID,
              stageName: 'Старое имя',
              stageColor: 'blue',
              systemState: 'active',
              outcome: null,
              assigneeId: USER_ID,
              deadline: null,
              resultIssued: false,
              extraCount: 0,
            },
            [IND_REG]: { kind: 'summary_number', v: 7, total: 7 },
          },
        },
      ],
      [KIND],
    );

    const map = hydrated.get(NODE_ID)!;
    expect(map[IND_REG]).toBeUndefined();
    expect(map[IND_TASK]).toMatchObject({
      stageName: 'Новое имя стадии',
      stageColor: 'emerald',
      assigneeName: 'Иванов И.И.',
    });

    const sqlDefs = buildFolderIndicatorSqlDefs([KIND], new Map(), hidden);
    expect(sqlDefs.has(IND_REG)).toBe(false);
    expect(sqlDefs.get(IND_TASK)).toEqual({ id: IND_TASK, valueKind: 'text' });

    // Security: не-админ не видит внутренности actions и скрытые показатели реестра;
    // без REGISTRY_READER все показатели реестров fail-closed скрываются.
    const sanitized = await hydrator.sanitizeKindsForUser(ACTOR, [KIND]);
    expect(sanitized[0]!.indicators?.map((i) => i.id)).toEqual([IND_TASK]);
    const failClosedHydrator = new FolderIndicatorHydratorService(
      { stagesByIds: vi.fn(async () => []) } as never,
      { findRefs: vi.fn(async () => []) } as never,
    );
    expect((await failClosedHydrator.hiddenIndicatorIds(ACTOR, [KIND])).has(IND_REG)).toBe(true);
  });

  it('formatIndicatorForCsv и buildFolderIndicatorSqlDefs покрывают все типы и агрегаты', () => {
    const labels = { true: 'Да', false: 'Нет' };
    expect(formatIndicatorForCsv(null, labels)).toBeNull();
    expect(formatIndicatorForCsv({ kind: 'summary_number', v: 4, total: 4 }, labels)).toBe(4);
    expect(
      formatIndicatorForCsv({ kind: 'summary_ratio', v: 2, matched: 2, total: 5 }, labels),
    ).toBe('2 из 5');
    expect(formatIndicatorForCsv({ kind: 'summary_bool', v: true, total: 1 }, labels)).toBe('Да');
    expect(formatIndicatorForCsv({ kind: 'summary_bool', v: false, total: 1 }, labels)).toBe('Нет');
    expect(formatIndicatorForCsv({ kind: 'summary_bool', v: null, total: 0 }, labels)).toBeNull();
    expect(
      formatIndicatorForCsv(
        {
          kind: 'pointer_registry',
          v: '01-26',
          registryId: REG_ID,
          rowId: TASK_ID,
          rowNumber: '01-26',
        },
        labels,
      ),
    ).toBe('01-26');
    expect(
      formatIndicatorForCsv(
        { kind: 'summary_value', v: { amount: 100, currencyId: REG_ID } },
        labels,
      ),
    ).toBe(100);

    const cfMoney = '90000000-0000-4000-8000-000000000001';
    const cfBool = '90000000-0000-4000-8000-000000000002';
    const cfNum = '90000000-0000-4000-8000-000000000003';
    const cfDatetime = '90000000-0000-4000-8000-000000000004';
    const cfDefs = new Map([
      [cfMoney, { id: cfMoney, type: 'money' as const }],
      [cfBool, { id: cfBool, type: 'bool' as const }],
      [cfNum, { id: cfNum, type: 'number' as const }],
      [cfDatetime, { id: cfDatetime, type: 'datetime' as const }],
    ]);
    const extraKind = {
      id: KIND_ID,
      name: 'Вид',
      indicators: [
        {
          ...TASK_IND,
          id: '40000000-0000-4000-8000-000000000011',
          source: { ...TASK_IND.source, extract: { kind: 'field', fieldId: cfBool } },
        },
        {
          ...REG_IND,
          id: '40000000-0000-4000-8000-000000000012',
          aggregate: { fn: 'all', match: [] },
        },
        {
          ...REG_IND,
          id: '40000000-0000-4000-8000-000000000013',
          aggregate: { fn: 'sum', field: `cf.${cfMoney}` },
        },
        {
          ...REG_IND,
          id: '40000000-0000-4000-8000-000000000014',
          aggregate: { fn: 'min', field: `cf.${cfNum}` },
        },
        {
          ...TASK_IND,
          id: '40000000-0000-4000-8000-000000000015',
          source: { ...TASK_IND.source, extract: { kind: 'deadline' } },
        },
        {
          ...TASK_IND,
          id: '40000000-0000-4000-8000-000000000016',
          source: { ...TASK_IND.source, extract: { kind: 'field', fieldId: cfDatetime } },
        },
      ],
    } as unknown as NodeKind;
    const defs = buildFolderIndicatorSqlDefs([extraKind], cfDefs);
    expect(defs.get('40000000-0000-4000-8000-000000000011')?.valueKind).toBe('boolean');
    expect(defs.get('40000000-0000-4000-8000-000000000012')?.valueKind).toBe('boolean');
    expect(defs.get('40000000-0000-4000-8000-000000000013')?.valueKind).toBe('money');
    expect(defs.get('40000000-0000-4000-8000-000000000014')?.valueKind).toBe('numeric');
    expect(defs.get('40000000-0000-4000-8000-000000000015')?.valueKind).toBe('datetime');
    expect(defs.get('40000000-0000-4000-8000-000000000016')?.valueKind).toBe('datetime');
  });
});

describe('FolderIndicatorRecalcService.recalcNode (#865)', () => {
  it('пересчитывает показатели, пропускает запись при совпадении и эмитит событие с audience', async () => {
    const update = vi.fn<(val: Record<string, unknown>) => Promise<void>>(async () => undefined);
    const emit = vi.fn(async () => undefined);
    const stored: { current: Record<string, unknown> } = { current: {} };

    const service = new FolderIndicatorRecalcService(
      {
        findInProject: vi.fn(async () => ({
          id: NODE_ID,
          kindId: KIND_ID,
          indicatorValues: stored.current,
        })),
        update: vi.fn(
          async (_tx: unknown, _id: string, data: { indicatorValues: Record<string, unknown> }) => {
            stored.current = data.indicatorValues;
            await update(data.indicatorValues);
          },
        ),
      } as never,
      { findById: vi.fn(async () => ({ ...KIND, indicators: [REG_IND] })) } as never,
      {
        findById: vi.fn(async () => ({
          id: PROJECT_ID,
          managerId: USER_ID,
          assistantIds: [],
          createdBy: USER_ID,
        })),
      } as never,
      { rowsOfProject: vi.fn(async () => [{ userId: USER_ID }]) } as never,
      { lockNode: vi.fn(async () => undefined) } as never,
      { emit } as never,
      { definitions: vi.fn(async () => []) } as never,
      { folderIndicatorTasks: vi.fn(async () => []) } as never,
      { liveStageFlags: vi.fn(async () => []), stagesCatalog: vi.fn(async () => []) } as never,
      {
        stageIndexForProject: vi.fn(async () => ({ stages: new Map() })),
        predicatePasses: () => true,
      } as never,
      {
        folderIndicatorRows: vi.fn(async () => [
          {
            id: 'r1',
            registryId: REG_ID,
            number: '1',
            createdAt: new Date(),
            updatedAt: new Date(),
            customFields: {},
          },
        ]),
      } as never,
    );

    const tx = {} as never;
    const first = await service.recalcNode(tx, PROJECT_ID, NODE_ID, USER_ID);
    expect(first.changed).toBe(true);
    expect(first.values[IND_REG]).toEqual({ kind: 'summary_number', v: 1, total: 1 });
    expect(emit).toHaveBeenCalledWith(
      tx,
      PROJECT_EVENTS.NODE_INDICATORS_UPDATED,
      expect.objectContaining({ projectId: PROJECT_ID, nodeId: NODE_ID, audience: [USER_ID] }),
      expect.any(Object),
    );

    // Повторный пересчёт тех же данных не пишет в БД и не эмитит событие.
    const second = await service.recalcNode(tx, PROJECT_ID, NODE_ID, USER_ID);
    expect(second.changed).toBe(false);
    expect(update).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledTimes(1);
  });
});
