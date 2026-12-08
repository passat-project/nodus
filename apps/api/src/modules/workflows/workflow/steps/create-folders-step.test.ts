import { describe, expect, it, vi } from 'vitest';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import { runCreateFoldersFromTreeStep } from './step-runner.mutations.js';
import type { StepRunContext } from './step-runner.service.js';
import type { WorkflowStepTargetRegistry } from './step-target.registry.js';

const TX = {} as TransactionClient;
const P_ID = '00000000-0000-4000-8000-000000000101';
const ACTOR = { id: '00000000-0000-4000-8000-000000000901', permissions: [] };

function makeCtx(overrides: Partial<StepRunContext> = {}): StepRunContext {
  return {
    host: { kind: 'project', id: P_ID },
    actor: ACTOR,
    via: { kind: 'button', name: 'В проектирование' },
    depth: 0,
    transition: vi.fn(),
    ...overrides,
  } as unknown as StepRunContext;
}

describe('runCreateFoldersFromTreeStep', () => {
  it('передаёт projectComposition в ProjectStepTarget.createFoldersFromTree и возвращает созданные узлы', async () => {
    const createFoldersFromTree = vi.fn(async () => ['n1', 'n2']);
    const targets = {
      find: vi.fn((kind: string) => (kind === 'project' ? { createFoldersFromTree } : undefined)),
    } as unknown as WorkflowStepTargetRegistry;

    const comp = {
      folders: [
        {
          tempId: 'f1',
          treeNodeId: 't1',
          kindId: '00000000-0000-4000-8000-000000000301',
          name: 'Этап 1',
        },
      ],
    };
    const entry = await runCreateFoldersFromTreeStep(
      targets,
      TX,
      'create_folders_from_tree',
      '1',
      makeCtx({ projectComposition: comp }),
    );

    expect(createFoldersFromTree).toHaveBeenCalledWith(TX, P_ID, comp, ACTOR);
    expect(entry).toEqual({
      step: '1',
      kind: 'create_folders_from_tree',
      skipped: false,
      records: [
        { kind: 'node', id: 'n1' },
        { kind: 'node', id: 'n2' },
      ],
    });
  });

  it('в режиме автоматики без окна (projectComposition = undefined) вызывает цель с { folders: [] } для узлов always', async () => {
    const createFoldersFromTree = vi.fn(async () => ['n_always']);
    const targets = {
      find: vi.fn(() => ({ createFoldersFromTree })),
    } as unknown as WorkflowStepTargetRegistry;

    const entry = await runCreateFoldersFromTreeStep(
      targets,
      TX,
      'create_folders_from_tree',
      '1',
      makeCtx({ projectComposition: undefined }),
    );

    expect(createFoldersFromTree).toHaveBeenCalledWith(TX, P_ID, { folders: [] }, ACTOR);
    expect(entry.skipped).toBe(false);
    expect(entry.records).toEqual([{ kind: 'node', id: 'n_always' }]);
  });

  it('пропускает шаг для не-проектного хоста', async () => {
    const createFoldersFromTree = vi.fn();
    const targets = {
      find: vi.fn(() => ({ createFoldersFromTree })),
    } as unknown as WorkflowStepTargetRegistry;

    const entry = await runCreateFoldersFromTreeStep(
      targets,
      TX,
      'create_folders_from_tree',
      '1',
      makeCtx({ host: { kind: 'task', id: 't1' } }),
    );

    expect(createFoldersFromTree).not.toHaveBeenCalled();
    expect(entry.skipped).toBe(true);
  });
});
