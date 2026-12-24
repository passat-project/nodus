import { describe, expect, it, vi } from 'vitest';

import { ProjectFormulaDefinitionHandler } from './formula-definition.handler.js';

/** Пересчёт проектов/папок по событиям реестра (#632, Р13): глобальное
 *  значение и удаление атрибута — массовый пересчёт партиями; смена
 *  привязок — все свои ячейки атрибута; чужие поля событий игнорируются;
 *  папке нужен её проект (без него — тихий пропуск). */

const DEF = '35560000-0000-4000-8000-000000000041';
const PROJECT = '21000000-0000-4000-8000-000000000041';
const NODE = '21000000-0000-4000-8000-000000000042';

const logger = () => ({ setContext: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() });

function event(payload: Record<string, unknown>, actorId: string | null = null) {
  return {
    id: 'evt-1',
    type: 'custom_field.definition_changed',
    actorId,
    payload,
    createdAt: '2026-11-07T00:00:00.000Z',
  };
}

function setup(
  over: {
    byField?: { cellId: string; hostKind: string; hostId: string; fieldId: string }[];
    byNumber?: { cellId: string; hostKind: string; hostId: string; fieldId: string }[];
    number?: number | null;
    queueReady?: boolean;
  } = {},
) {
  const formulas = {
    lockProjects: vi.fn(async () => undefined),
    recalcProjectCells: vi.fn(async () => undefined),
    recalcNodeCells: vi.fn(async () => undefined),
    recalcNodes: vi.fn(async () => undefined),
  };
  const cells = {
    dependentCellsByField: vi.fn(async () => over.byField ?? []),
    dependentCellsByAttrNumber: vi.fn(async () => over.byNumber ?? []),
    numberByDefinitionId: vi.fn(async () => over.number ?? null),
  };
  const nodes = {
    listByIds: vi.fn<(ids: readonly string[]) => Promise<{ id: string; projectId: string }[]>>(
      async (ids) => ids.filter((id) => id === NODE).map((id) => ({ id, projectId: PROJECT })),
    ),
  };
  const txRunner = { run: vi.fn((fn: (tx: unknown) => unknown) => fn({})) };
  const queue =
    over.queueReady !== undefined
      ? { isReady: vi.fn(() => over.queueReady!), enqueue: vi.fn(async () => undefined) }
      : undefined;
  const handler = new ProjectFormulaDefinitionHandler(
    txRunner as never,
    formulas as never,
    nodes as never,
    cells as never,
    logger() as never,
    queue as never,
  );
  return { handler, formulas, cells, nodes, txRunner, queue };
}

describe('ProjectFormulaDefinitionHandler (#632, Р13)', () => {
  it('чужие изменения определения и битый payload — тишина', async () => {
    const d = setup();
    await d.handler.handle(event({ definitionId: DEF, change: 'updated', fields: ['hint'] }));
    await d.handler.handle(event({ definitionId: 'не-uuid', change: 'updated' }));
    expect(d.cells.dependentCellsByField).not.toHaveBeenCalled();
    expect(d.cells.dependentCellsByAttrNumber).not.toHaveBeenCalled();
  });

  it('смена привязок: свои ячейки атрибута пересчитаны через recalcProjectsThenNodes', async () => {
    const d = setup({
      byField: [
        { cellId: 'c1', hostKind: 'project', hostId: PROJECT, fieldId: DEF },
        { cellId: 'c2', hostKind: 'node', hostId: NODE, fieldId: DEF },
        { cellId: 'c3', hostKind: 'task', hostId: 't1', fieldId: DEF },
      ],
    });
    await d.handler.handle(
      event({ definitionId: DEF, change: 'updated', fields: ['bindings'] }, 'user-1'),
    );
    expect(d.formulas.recalcProjectCells).toHaveBeenCalledWith({}, 'user-1', PROJECT, [], 1);
    expect(d.formulas.lockProjects).toHaveBeenCalledWith({}, [PROJECT]);
    expect(d.formulas.recalcNodes).toHaveBeenCalledWith({}, 'user-1', PROJECT, [NODE], 1);
    expect(d.formulas.recalcProjectCells).toHaveBeenCalledTimes(1);
    expect(d.formulas.recalcNodes).toHaveBeenCalledTimes(1);
  });

  it('удаление: номер из payload, потребители номера пересчитаны', async () => {
    const d = setup({
      byNumber: [{ cellId: 'c1', hostKind: 'node', hostId: NODE, fieldId: 'f1' }],
      number: 7,
    });
    await d.handler.handle(event({ definitionId: DEF, change: 'deleted', number: 7 }, 'user-2'));
    expect(d.cells.numberByDefinitionId).not.toHaveBeenCalled();
    expect(d.formulas.recalcNodeCells).toHaveBeenCalledWith({}, 'user-2', PROJECT, NODE, [7], 1);
  });

  it('номера нет или пустая выборка — без пересчёта; папка без проекта пропущена', async () => {
    const noNumber = setup({ number: null });
    await noNumber.handler.handle(event({ definitionId: DEF, change: 'deleted' }));
    expect(noNumber.cells.dependentCellsByAttrNumber).not.toHaveBeenCalled();

    const orphan = setup({
      byNumber: [{ cellId: 'c1', hostKind: 'node', hostId: 'node-without-project', fieldId: 'f1' }],
      number: 3,
    });
    await orphan.handler.handle(event({ definitionId: DEF, change: 'deleted', number: 3 }));
    expect(orphan.formulas.recalcNodeCells).not.toHaveBeenCalled();
    expect(orphan.formulas.recalcProjectCells).not.toHaveBeenCalled();
  });

  it('BIZ-08: смена defaultFormula партионно материализует проекты и папки затронутых типов', async () => {
    const formulas = {
      recalcProjectCells: vi.fn(async () => undefined),
      recalcNodeCells: vi.fn(async () => undefined),
      materializeBindings: vi.fn(async () => undefined),
    };
    const cells = {
      dependentCellsByField: vi.fn(async () => []),
      dependentCellsByAttrNumber: vi.fn(async () => []),
      numberByDefinitionId: vi.fn(async () => null),
      bindingTargetsForChange: vi.fn(async (q: { targetKind: string }) =>
        q.targetKind === 'project_type'
          ? [{ targetKind: 'project_type', targetId: 'pt-1' }]
          : [{ targetKind: 'node_kind', targetId: 'nk-1' }],
      ),
    };
    const tx = {
      project: { findMany: vi.fn(async () => [{ id: PROJECT, typeId: 'pt-1' }]) },
      projectNode: {
        findMany: vi.fn(async () => [{ id: NODE, projectId: PROJECT, kindId: 'nk-1' }]),
      },
    };
    const txRunner = {
      run: (fn: (c: unknown) => unknown) => fn(tx),
      read: (fn: (c: unknown) => unknown) => fn(tx),
    };
    const handler = new ProjectFormulaDefinitionHandler(
      txRunner as never,
      formulas as never,
      { listByIds: vi.fn(async () => []) } as never,
      cells as never,
      logger() as never,
    );

    await handler.handle(
      event({ definitionId: DEF, change: 'updated', fields: ['defaultFormula'] }, 'user-1'),
    );

    expect(formulas.materializeBindings).toHaveBeenCalledWith(
      tx,
      'user-1',
      'project',
      PROJECT,
      PROJECT,
      'pt-1',
    );
    expect(formulas.materializeBindings).toHaveBeenCalledWith(
      tx,
      'user-1',
      'node',
      PROJECT,
      NODE,
      'nk-1',
    );
    expect(cells.dependentCellsByField).not.toHaveBeenCalled();
  });

  it('батчинг по 20 хостов на транзакцию и маршрутизация в опциональную queue', async () => {
    const projectCells = Array.from({ length: 25 }, (_, i) => ({
      cellId: `cp-${i}`,
      hostKind: 'project',
      hostId: `p-${String(i).padStart(2, '0')}`,
      fieldId: DEF,
    }));
    const nodeCells = Array.from({ length: 25 }, (_, i) => ({
      cellId: `cn-${i}`,
      hostKind: 'node',
      hostId: `n-${String(i).padStart(2, '0')}`,
      fieldId: DEF,
    }));
    const batched = setup({ byField: [...projectCells, ...nodeCells] });
    batched.nodes.listByIds.mockImplementation(async (ids: readonly string[]) =>
      ids.map((id) => ({ id, projectId: PROJECT })),
    );
    await batched.handler.handle(
      event({ definitionId: DEF, change: 'updated', fields: ['bindings'] }, 'user-1'),
    );
    // 25 проектов → 2 транзакции (20 + 5), 25 папок → 2 транзакции (20 + 5).
    expect(batched.txRunner.run).toHaveBeenCalledTimes(4);
    expect(batched.formulas.recalcProjectCells).toHaveBeenCalledTimes(25);
    expect(batched.formulas.recalcNodes).toHaveBeenCalledTimes(2);

    // При готовой очереди handle ставит событие в BullMQ и не пересчитывает inline;
    // processEvent исполняет пересчёт напрямую.
    const queued = setup({
      byNumber: [{ cellId: 'c1', hostKind: 'project', hostId: PROJECT, fieldId: 'f1' }],
      number: 5,
      queueReady: true,
    });
    const evt = event({ definitionId: DEF, change: 'deleted', number: 5 }, 'user-3');
    await queued.handler.handle(evt);
    expect(queued.queue!.enqueue).toHaveBeenCalledWith(evt);
    expect(queued.formulas.recalcProjectCells).not.toHaveBeenCalled();

    await queued.handler.processEvent(evt);
    expect(queued.formulas.recalcProjectCells).toHaveBeenCalledWith({}, 'user-3', PROJECT, [5], 1);
  });
});
