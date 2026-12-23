import { describe, expect, it, vi } from 'vitest';
import { PROJECT_EVENTS, TASK_EVENTS } from '@nodus/contracts';

import { ProjectFormulaRecalcHandler } from './formula-recalc.handler.js';
import { TaskTypeChangedProjectFormulaHandler } from './formula-task-source.handler.js';
import { recalcProjectsThenNodes } from './project-formula-registry.helpers.js';

const P1 = '00000000-0000-4000-8000-000000000101';
const P2 = '00000000-0000-4000-8000-000000000202';
const NODE_ID = '00000000-0000-4000-8000-000000000301';
const TASK_ID = '00000000-0000-4000-8000-000000000401';

/** Тесты порядка блокировок проектов/папок и делегирования TYPE_CHANGED / visibility в BullMQ. */
describe('Project formula routing & canonical lock order (Wave 8A)', () => {
  it('recalcProjectsThenNodes блокирует все проекты (вкл. проекты папок) в порядке id ASC до recalcProjectCells', async () => {
    const order: string[] = [];
    const formulas = {
      lockProjects: vi.fn(async (_tx: unknown, ids: string[]) => {
        order.push(`lock:${ids.join(',')}`);
      }),
      recalcProjectCells: vi.fn(async (_tx: unknown, _a: unknown, pid: string) => {
        order.push(`proj:${pid}`);
      }),
      recalcNodes: vi.fn(async (_tx: unknown, _a: unknown, pid: string, nids: string[]) => {
        order.push(`nodes:${pid}:${nids.join(',')}`);
      }),
    };
    const nodes = { listByIds: vi.fn(async () => [{ id: NODE_ID, projectId: P1 }]) };
    await recalcProjectsThenNodes(
      { formulas: formulas as never, nodes: nodes as never },
      {} as never,
      'u1',
      new Map([[P2, 1]]),
      new Map([[NODE_ID, 1]]),
    );
    expect(order).toEqual([`lock:${P1},${P2}`, `proj:${P2}`, `nodes:${P1}:${NODE_ID}`]);
  });

  it('TaskTypeChangedProjectFormulaHandler и ProjectFormulaRecalcHandler (visibility) делегируют в runner без дубля', async () => {
    const txRunner = { run: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn({})) };
    const formulas = {
      lockProjects: vi.fn(async () => undefined),
      recalcProjectCells: vi.fn(async () => undefined),
      recalcNodes: vi.fn(async () => undefined),
    };
    const nodes = { listByIds: vi.fn(async () => []) };
    const runner = { enqueueOrRun: vi.fn(async () => undefined) };
    const cells = {
      dependentCellsByDepPrefix: vi.fn(async () => []),
      dependentCellsByDepKey: vi.fn(async () => []),
    };

    const typeHandler = new TaskTypeChangedProjectFormulaHandler(
      txRunner as never,
      formulas as never,
      nodes as never,
      cells as never,
      runner as never,
    );
    await typeHandler.handle({
      id: 'e-pttc',
      type: TASK_EVENTS.TYPE_CHANGED,
      actorId: 'u1',
      payload: { taskId: TASK_ID, number: 1, audience: [], projectId: P2, nodeId: null },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(runner.enqueueOrRun).toHaveBeenCalledTimes(1);

    runner.enqueueOrRun.mockClear();
    cells.dependentCellsByDepKey.mockClear();
    const projHandler = new ProjectFormulaRecalcHandler(
      txRunner as never,
      formulas as never,
      cells as never,
      { setContext: vi.fn(), debug: vi.fn(), warn: vi.fn() } as never,
      runner as never,
    );
    await projHandler.handle({
      id: 'e-pv',
      type: PROJECT_EVENTS.UPDATED,
      actorId: 'u1',
      payload: { projectId: P1, fields: ['visibility'] },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(runner.enqueueOrRun).toHaveBeenCalledTimes(1);
    expect(cells.dependentCellsByDepKey).not.toHaveBeenCalled();
  });
});
