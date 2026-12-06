import { describe, expect, it, vi } from 'vitest';
import type { WorkflowActor } from '../../../core/ports/workflow-entity.port.js';
import { FolderWorkflowBridgeProvider } from './folder-workflow-bridge.provider.js';

const NODE_ID = '10000000-0000-4000-8000-000000000001';
const ACTOR: WorkflowActor = { id: '20000000-0000-4000-8000-000000000001', permissions: [] };
const TX = {} as never;

describe('FolderWorkflowBridgeProvider (#865)', () => {
  it('оценивает условия показа (AND) и валидаторы с override', async () => {
    const runtime = {
      conditionPasses: vi.fn(async () => false),
      validatorReason: vi.fn(async () => null),
    };
    const provider = new FolderWorkflowBridgeProvider(
      { runtime: vi.fn(async () => runtime) } as never,
      { inputsForHost: vi.fn(async () => []) } as never,
      { run: vi.fn(async () => ({ createdTaskIds: ['t-1'], createdRegistryRowIds: [] })) } as never,
      {} as never,
    );

    // Условие не прошло → visible=false.
    const hidden = await provider.evaluateActionRules(TX, NODE_ID, ACTOR, new Set(), false, {
      conditions: [{ kind: 'formula', formula: 'false' }],
      validators: [],
    });
    expect(hidden).toEqual({
      visible: false,
      blockedBy: [],
      canOverride: false,
      overrideForbidden: false,
    });

    // Условие прошло, валидатор заблокировал с запретом обхода.
    runtime.conditionPasses.mockResolvedValue(true);
    runtime.validatorReason.mockResolvedValue({
      kind: 'formula',
      title: 'Проверка',
      message: 'Нельзя',
    } as never);
    const blocked = await provider.evaluateActionRules(
      TX,
      NODE_ID,
      ACTOR,
      new Set(['manager']),
      true,
      {
        conditions: [{ kind: 'formula', formula: 'true' }],
        validators: [
          {
            kind: 'formula',
            title: 'Проверка',
            formula: 'false',
            override: { mode: 'forbidden' },
          },
        ],
      },
    );
    expect(blocked.visible).toBe(true);
    expect(blocked.blockedBy).toHaveLength(1);
    expect(blocked.canOverride).toBe(false);
    expect(blocked.overrideForbidden).toBe(true);

    // Валидатор прошёл → visible=true, blockedBy=[].
    runtime.validatorReason.mockResolvedValue(null);
    const ok = await provider.evaluateActionRules(TX, NODE_ID, ACTOR, new Set(), false, {
      conditions: [],
      validators: [
        { kind: 'formula', title: 'Ок', formula: 'true', override: { mode: 'default' } },
      ],
    });
    expect(ok).toEqual({
      visible: true,
      blockedBy: [],
      canOverride: false,
      overrideForbidden: false,
    });
  });

  it('делегирует stepInputsForNode и runNodeActionSteps', async () => {
    const inputsForHost = vi.fn(async () => []);
    const run = vi.fn(async () => [
      { kind: 'create_tasks', records: [{ kind: 'task', id: 't-1' }] },
    ]);
    const provider = new FolderWorkflowBridgeProvider(
      {} as never,
      { inputsForHost } as never,
      { run } as never,
      {} as never,
    );

    await provider.stepInputsForNode(TX, NODE_ID, ACTOR, []);
    expect(inputsForHost).toHaveBeenCalledWith(TX, { kind: 'node', id: NODE_ID }, ACTOR, []);

    expect(
      await provider.runNodeActionSteps(TX, NODE_ID, ACTOR, { id: 'a1', name: 'Пуск' }, []),
    ).toEqual({ createdTaskIds: [] });

    const res = await provider.runNodeActionSteps(TX, NODE_ID, ACTOR, { id: 'a1', name: 'Пуск' }, [
      { id: 's1', kind: 'create_tasks' } as never,
    ]);
    expect(res.createdTaskIds).toEqual(['t-1']);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
