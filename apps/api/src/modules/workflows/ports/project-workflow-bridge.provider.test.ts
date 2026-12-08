import { describe, expect, it, vi } from 'vitest';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { WorkflowRepository } from '../workflow/workflow.repository.js';
import {
  remapBridgeLayout,
  remapBridgeRules,
  toBridgeStageDto,
} from './project-workflow-bridge.helpers.js';
import { ProjectWorkflowBridgeProvider } from './project-workflow-bridge.provider.js';

function makeTx() {
  return {
    workflow: { create: vi.fn(async () => ({})) },
    workflowStage: { createMany: vi.fn(async () => ({ count: 2 })) },
    workflowTransition: { createMany: vi.fn(async () => ({ count: 2 })) },
    workflowAction: { createMany: vi.fn(async () => ({ count: 1 })) },
  } as unknown as TransactionClient & {
    workflow: { create: ReturnType<typeof vi.fn> };
    workflowStage: { createMany: ReturnType<typeof vi.fn> };
    workflowTransition: { createMany: ReturnType<typeof vi.fn> };
    workflowAction: { createMany: ReturnType<typeof vi.fn> };
  };
}

describe('ProjectWorkflowBridgeProvider и helpers (#856)', () => {
  it('createSimpleProjectWorkflow создаёт маршрут kind=project с двумя стадиями и двумя кнопками', async () => {
    const tx = makeTx();
    const workflows = {} as unknown as WorkflowRepository;
    const bridge = new ProjectWorkflowBridgeProvider(workflows);

    const res = await bridge.createSimpleProjectWorkflow(tx, 'Маршрут типа');

    expect(res.workflowId).toBeTruthy();
    expect(res.initialStageId).toBeTruthy();
    expect(tx.workflow.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ name: 'Маршрут типа', kind: 'project', version: 1 }),
      }),
    );
    const stages = tx.workflowStage.createMany.mock.calls[0]![0].data;
    expect(stages).toHaveLength(2);
    expect(stages[0]).toMatchObject({ name: 'Действует', isInitial: true, systemState: 'active' });
    expect(stages[1]).toMatchObject({
      name: 'Завершён',
      systemState: 'closed',
      outcome: 'success',
    });
    const transitions = tx.workflowTransition.createMany.mock.calls[0]![0].data;
    expect(transitions).toHaveLength(2);
    expect(transitions[0].name).toBe('Завершить');
    expect(transitions[1].name).toBe('Вернуть в работу');
  });

  it('copyProjectWorkflow копирует стадии, переходы, действия и перемаппивает layout и правила', async () => {
    const tx = makeTx();
    const workflows = {
      findMeta: vi.fn(async () => ({
        layout: { stages: { s1: { x: 10, y: 20 } }, transitions: { t1: { bend: 5 } } },
        rules: [
          { id: 'r1', event: { kind: 'stage_reached', stageId: 's1' } },
          { id: 'r2', event: { kind: 'created' } },
        ],
      })),
      load: vi.fn(async () => ({
        stages: [
          {
            id: 's1',
            workflowId: 'wf-src',
            name: 'Подготовка',
            color: 'neutral',
            sortOrder: 0,
            systemState: 'backlog',
            outcome: null,
            resultIssued: false,
            readOnlyFields: ['title'],
            isInitial: true,
          },
          {
            id: 's2',
            workflowId: 'wf-src',
            name: 'Завершён',
            color: 'success',
            sortOrder: 1,
            systemState: 'closed',
            outcome: 'success',
            resultIssued: false,
            isInitial: false,
          },
        ],
        transitions: [
          {
            id: 't1',
            name: 'Завершить',
            fromStageId: 's1',
            toStageId: 's2',
            display: 'primary',
            intent: 'action',
            sortOrder: 0,
            rules: { steps: [{ kind: 'transition', to: { kind: 'button', transitionId: 't1' } }] },
            form: {},
            press: { quorum: 'all', sources: [] },
          },
        ],
        actions: [
          {
            id: 'a1',
            name: 'Уведомить',
            stageId: 's1',
            display: 'button',
            intent: 'service',
            sortOrder: 0,
            rules: { conditions: [{ kind: 'stage', stageId: 's2' }] },
            form: {},
          },
        ],
      })),
    };
    const bridge = new ProjectWorkflowBridgeProvider(workflows as unknown as WorkflowRepository);

    const copied = await bridge.copyProjectWorkflow(tx, 'wf-src', 'Копия');

    expect(copied.workflowId).not.toBe('wf-src');
    expect(copied.initialStageId).not.toBe('s1');
    const createdWf = tx.workflow.create.mock.calls[0]![0].data;
    expect(Object.keys(createdWf.layout.stages)).toEqual([copied.initialStageId]);
    expect(createdWf.rules[0].event.stageId).toBe(copied.initialStageId);
    expect(createdWf.rules[0].id).not.toBe('r1');
    expect(tx.workflowTransition.createMany).toHaveBeenCalledTimes(1);
    expect(tx.workflowAction.createMany).toHaveBeenCalledTimes(1);
    const copiedStages = tx.workflowStage.createMany.mock.calls[0]![0].data;
    expect(copiedStages[0].readOnlyFields).toEqual(['title']);
    const copiedTr = tx.workflowTransition.createMany.mock.calls[0]![0].data[0];
    expect(copiedTr.rules.steps[0].to.transitionId).toBe(copiedTr.id);
    expect(copiedTr.press).toEqual({ quorum: 'all', sources: [] });
    const copiedAct = tx.workflowAction.createMany.mock.calls[0]![0].data[0];
    expect(copiedAct.rules.conditions[0].stageId).toBe(copiedStages[1].id);
  });

  it('copyProjectWorkflow падает на простой маршрут, если исходный пуст', async () => {
    const tx = makeTx();
    const workflows = {
      findMeta: vi.fn(async () => null),
      load: vi.fn(async () => ({ stages: [], transitions: [], actions: [] })),
    };
    const bridge = new ProjectWorkflowBridgeProvider(workflows as unknown as WorkflowRepository);
    const res = await bridge.copyProjectWorkflow(tx, 'missing', 'Фолбэк');
    expect(res.workflowId).toBeTruthy();
    expect(tx.workflowStage.createMany).toHaveBeenCalledTimes(1);
  });

  it('initialStageOf, findStage, stagesByIds и stagesCatalog отдают отсортированный каталог', async () => {
    const s1 = {
      id: 's1',
      workflowId: 'wf-1',
      name: 'В работе',
      color: 'info',
      sortOrder: 1,
      systemState: 'active',
      outcome: null,
      isInitial: false,
    };
    const s0 = {
      id: 's0',
      workflowId: 'wf-1',
      name: 'Подготовка',
      color: 'neutral',
      sortOrder: 0,
      systemState: 'backlog',
      outcome: null,
      isInitial: true,
    };
    const workflows = {
      findStages: vi.fn(async () => [s1, s0]),
      findStageById: vi.fn(async (id: string) => (id === 's0' ? s0 : null)),
      stagesByIds: vi.fn(async () => [s0, s1]),
      findStagesOfWorkflows: vi.fn(async () => [s1, s0]),
    };
    const bridge = new ProjectWorkflowBridgeProvider(workflows as unknown as WorkflowRepository);

    expect((await bridge.initialStageOf('wf-1')).id).toBe('s0');
    expect((await bridge.findStage('s0'))?.name).toBe('Подготовка');
    expect(await bridge.findStage('missing')).toBeNull();
    expect((await bridge.stagesByIds(['s0', 's1'])).size).toBe(2);
    expect(await bridge.stagesCatalog([])).toEqual([]);

    const catalog = await bridge.stagesCatalog([
      { id: 'pt-1', name: 'Договор', workflowId: 'wf-1' },
    ]);
    expect(catalog.map((c) => c.id)).toEqual(['s0', 's1']);
    expect(catalog[0]).toMatchObject({ typeId: 'pt-1', typeName: 'Договор' });

    // Пустые стадии → notFound
    workflows.findStages.mockResolvedValueOnce([]);
    await expect(bridge.initialStageOf('wf-empty')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('helpers корректно обрабатывают невалидный layout/rules и маппинг стадии', () => {
    expect(remapBridgeLayout(null, new Map(), new Map())).toEqual({});
    expect(remapBridgeRules('not-array', new Map())).toEqual([]);
    const dto = toBridgeStageDto({
      id: 's1',
      workflowId: 'wf',
      name: 'Старт',
      color: 'info',
      sortOrder: 0,
      systemState: 'active',
      outcome: null,
      isInitial: true,
    });
    expect(dto.outcome).toBeNull();
  });
});
