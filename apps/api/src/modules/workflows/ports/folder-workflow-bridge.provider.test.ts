import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  FolderActionCondition,
  FolderActionValidator,
  ProjectRole,
  TransitionBlockReason,
} from '@nodus/contracts';

import type { WorkflowActor } from '../../../core/ports/workflow-entity.port.js';
import { FolderWorkflowBridgeProvider } from './folder-workflow-bridge.provider.js';

const NODE_ID = '10000000-0000-4000-8000-000000000001';
const ACTOR: WorkflowActor = { id: '20000000-0000-4000-8000-000000000001', permissions: [] };
const TX = {} as never;

/** Создаёт провайдер с управляемым вычислителем условий и валидаторов. */
function makeBridge() {
  const conditionPasses = vi.fn<() => Promise<boolean>>();
  const validatorReason = vi.fn<() => Promise<TransitionBlockReason | null>>();
  const conditions = { runtime: vi.fn(async () => ({ conditionPasses, validatorReason })) };
  const provider = new FolderWorkflowBridgeProvider(
    conditions as never,
    { inputsForHost: vi.fn(async () => []) } as never,
    { run: vi.fn(async () => []) } as never,
  );
  return { provider, conditions, conditionPasses, validatorReason };
}

function makeValidator(
  mode: 'default' | 'forbidden' = 'default',
  extraUserIds: string[] = [],
): FolderActionValidator {
  return {
    kind: 'formula',
    title: 'Проверка формулы',
    formula: { op: 'const', value: true } as never,
    override: { mode, extraUserIds },
  };
}

describe('FolderWorkflowBridgeProvider (#865)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('оценивает условия показа (AND) и валидаторы с override', async () => {
    const { provider, conditionPasses, validatorReason } = makeBridge();
    conditionPasses.mockResolvedValue(false);
    validatorReason.mockResolvedValue(null);

    const hidden = await provider.evaluateActionRules(TX, NODE_ID, ACTOR, new Set(), false, {
      conditions: [{ kind: 'formula', formula: { kind: 'literal', value: false } }],
      validators: [],
    });
    expect(hidden).toEqual({
      visible: false,
      blockedBy: [],
      canOverride: false,
      overrideForbidden: false,
    });

    conditionPasses.mockResolvedValue(true);
    validatorReason.mockResolvedValue({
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
        conditions: [{ kind: 'formula', formula: { kind: 'literal', value: true } }],
        validators: [makeValidator('forbidden')],
      },
    );
    expect(blocked).toMatchObject({
      visible: true,
      canOverride: false,
      overrideForbidden: true,
    });
    expect(blocked.blockedBy).toHaveLength(1);

    validatorReason.mockResolvedValue(null);
    const ok = await provider.evaluateActionRules(TX, NODE_ID, ACTOR, new Set(), false, {
      conditions: [],
      validators: [makeValidator('default')],
    });
    expect(ok).toEqual({
      visible: true,
      blockedBy: [],
      canOverride: false,
      overrideForbidden: false,
    });
  });

  it('делегирует stepInputsForNode и runNodeActionSteps, запрещая transition в рантайме', async () => {
    const inputsForHost = vi.fn(async () => []);
    const run = vi.fn(async () => [
      { kind: 'create_tasks', records: [{ kind: 'task', id: 't-1' }] },
    ]);
    const provider = new FolderWorkflowBridgeProvider(
      {} as never,
      { inputsForHost } as never,
      { run } as never,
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

  it('evaluateActionConditions: пустой список → true, иначе проверяет все условия до первого отказа', async () => {
    const { provider, conditions, conditionPasses } = makeBridge();
    await expect(provider.evaluateActionConditions(TX, NODE_ID, ACTOR, [])).resolves.toBe(true);
    expect(conditions.runtime).not.toHaveBeenCalled();

    const conds = [
      { kind: 'formula', formula: { op: 'const', value: true } },
      { kind: 'formula', formula: { op: 'const', value: false } },
    ] as unknown as FolderActionCondition[];

    conditionPasses.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
    await expect(provider.evaluateActionConditions(TX, NODE_ID, ACTOR, conds)).resolves.toBe(true);

    conditionPasses.mockReset().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await expect(provider.evaluateActionConditions(TX, NODE_ID, ACTOR, conds)).resolves.toBe(false);
    expect(conditionPasses).toHaveBeenCalledTimes(1);
  });

  it('evaluateActionValidators: пустой список, прохождение, отказ, разрешение и forbidden', async () => {
    const { provider, conditions, validatorReason } = makeBridge();
    await expect(
      provider.evaluateActionValidators(TX, NODE_ID, ACTOR, new Set(), false, []),
    ).resolves.toEqual({ blockedBy: [], canOverride: false, overrideForbidden: false });
    expect(conditions.runtime).not.toHaveBeenCalled();

    validatorReason.mockResolvedValueOnce(null);
    await expect(
      provider.evaluateActionValidators(TX, NODE_ID, ACTOR, new Set(), false, [makeValidator()]),
    ).resolves.toEqual({ blockedBy: [], canOverride: false, overrideForbidden: false });

    const reason = { kind: 'formula', message: 'Не пройдена проверка' } as TransitionBlockReason;
    validatorReason.mockResolvedValueOnce(reason);
    await expect(
      provider.evaluateActionValidators(TX, NODE_ID, ACTOR, new Set<ProjectRole>(), false, [
        makeValidator('default'),
      ]),
    ).resolves.toEqual({ blockedBy: [reason], canOverride: false, overrideForbidden: false });

    validatorReason.mockResolvedValueOnce(reason);
    await expect(
      provider.evaluateActionValidators(
        TX,
        NODE_ID,
        ACTOR,
        new Set<ProjectRole>(['manager']),
        false,
        [makeValidator('default')],
      ),
    ).resolves.toEqual({ blockedBy: [reason], canOverride: true, overrideForbidden: false });

    validatorReason.mockResolvedValueOnce(reason);
    await expect(
      provider.evaluateActionValidators(
        TX,
        NODE_ID,
        ACTOR,
        new Set<ProjectRole>(['manager']),
        true,
        [makeValidator('forbidden')],
      ),
    ).resolves.toEqual({ blockedBy: [reason], canOverride: false, overrideForbidden: true });
  });
});
