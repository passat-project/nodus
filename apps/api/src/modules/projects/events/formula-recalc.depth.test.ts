import { describe, expect, it, vi } from 'vitest';

import {
  ProjectFormulaRecalcHandler,
  ProjectNodeFormulaRecalcHandler,
} from './formula-recalc.handler.js';

const PROJECT = '63200000-0000-4000-8000-000000000601';
const OTHER_PROJECT = '63200000-0000-4000-8000-000000000602';
const NODE = '63200000-0000-4000-8000-000000000603';
const OTHER_NODE = '63200000-0000-4000-8000-000000000604';
const FIELD = '63200000-0000-4000-8000-000000000605';

const logger = () => ({ setContext: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() });

function event(type: string, payload: Record<string, unknown>) {
  return { id: 'evt-1', type, actorId: null, payload, createdAt: '2026-11-06T00:00:00.000Z' };
}

describe('ProjectFormulaRecalcHandler & ProjectNodeFormulaRecalcHandler: onlyDependentOwn & formulaDepth', () => {
  it('только cf.* или formulaWrite: true — передаётся onlyDependentOwn и max(cellDepth, formulaDepth) + 1', async () => {
    const formulas = { recalcProjectCells: vi.fn(), recalcNodes: vi.fn() };
    const cells = {
      numberByDefinitionId: vi.fn(async () => 12),
      depthOf: vi.fn(async () => 1),
      dependentCellsByDepKey: vi.fn(async () => [{ hostKind: 'node', hostId: OTHER_NODE }]),
      dependentCellsByDepPrefix: vi.fn(async () => []),
      cleanupHost: vi.fn(async () => undefined),
    };
    const handler = new ProjectFormulaRecalcHandler(
      { run: (fn: (tx: unknown) => unknown) => fn({}) } as never,
      formulas as never,
      cells as never,
      logger() as never,
    );

    // Только кастомные атрибуты (без системных полей) → onlyDependentOwn: true, system-ссылки папок не читаются.
    await handler.handle(event('project.updated', { projectId: PROJECT, fields: [`cf.${FIELD}`] }));
    expect(formulas.recalcProjectCells).toHaveBeenCalledWith({}, null, PROJECT, [12], 2, {
      onlyDependentOwn: true,
    });
    expect(cells.dependentCellsByDepKey).not.toHaveBeenCalled();

    // Системное поле + formulaWrite: true с formulaDepth: 4 → глубина max(1, 4) + 1 = 5 и onlyDependentOwn: true.
    formulas.recalcProjectCells.mockClear();
    await handler.handle(
      event('project.updated', {
        projectId: PROJECT,
        fields: ['name'],
        formulaWrite: true,
        formulaDepth: 4,
      }),
    );
    expect(formulas.recalcProjectCells).toHaveBeenCalledWith({}, null, PROJECT, [], 5, {
      onlyDependentOwn: true,
    });
    expect(cells.dependentCellsByDepKey).not.toHaveBeenCalled();
  });

  it('formulaWrite: true и formulaDepth на папке пробрасывают depth + 1 и { onlyDependentOwn: true }', async () => {
    const formulas = {
      recalcNodeCells: vi.fn(async () => void 0),
      recalcNodes: vi.fn(async () => void 0),
      recalcProjectCells: vi.fn(async () => void 0),
    };
    const cells = {
      numberByDefinitionId: vi.fn(async () => null),
      depthOf: vi.fn(async () => 1),
      dependentCellsByDepKey: vi.fn(async () => [
        { cellId: 'c-project', hostKind: 'project', hostId: OTHER_PROJECT, fieldId: FIELD },
      ]),
    };
    const handler = new ProjectNodeFormulaRecalcHandler(
      { run: (fn: (tx: unknown) => unknown) => fn({}) } as never,
      formulas as never,
      cells as never,
      logger() as never,
    );

    await handler.handle(
      event('project.node_updated', {
        projectId: PROJECT,
        nodeId: NODE,
        fields: ['name'],
        formulaWrite: true,
        formulaDepth: 3,
      }),
    );
    expect(formulas.recalcNodeCells).toHaveBeenCalledWith({}, null, PROJECT, NODE, [], 4, {
      onlyDependentOwn: true,
    });
    expect(cells.dependentCellsByDepKey).not.toHaveBeenCalled();
    expect(formulas.recalcNodes).not.toHaveBeenCalled();
  });
});
