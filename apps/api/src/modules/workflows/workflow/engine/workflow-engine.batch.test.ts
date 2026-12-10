import { describe, expect, it, vi } from 'vitest';

import { WorkflowEngine } from './workflow-engine.js';

/** Unit-тесты батч-вычисления переходов и действий `WorkflowEngine.availableBundleBatch` (PERF-01). */
describe('WorkflowEngine.availableBundleBatch (PERF-01)', () => {
  it('грузит каждый уникальный workflow 1 раз и зовёт adapter.subjectBatch единожды на страницу', async () => {
    const stageA = '11111111-1111-4111-8111-111111111111';
    const stageB = '22222222-2222-4222-8222-222222222222';
    const wfId = '33333333-3333-4333-8333-333333333333';
    const trId = '44444444-4444-4444-8444-444444444444';

    const loadedWorkflow = {
      id: wfId,
      stages: [
        {
          id: stageA,
          code: null,
          name: 'Новая',
          systemState: 'backlog',
          archivedAt: null,
          workflowId: wfId,
          color: 'neutral',
          sortOrder: 0,
          isInitial: true,
          outcome: null,
        },
        {
          id: stageB,
          code: null,
          name: 'В работе',
          systemState: 'active',
          archivedAt: null,
          workflowId: wfId,
          color: 'info',
          sortOrder: 1,
          isInitial: false,
          outcome: null,
        },
      ],
      transitions: [
        {
          id: trId,
          name: 'В работу',
          fromStageId: stageA,
          toStageId: stageB,
          display: 'primary' as const,
          intent: 'action' as const,
          sortOrder: 0,
          rules: { conditions: [], validators: [], steps: [] },
        },
      ],
      actions: [],
    };

    const baseFacts = {
      stageId: stageA,
      acceptRequired: false,
      creatorIsAssignee: false,
      openSubtasks: 0,
      reviewSubtasks: 0,
      checklistDone: 0,
      checklistTotal: 0,
      spentMinutes: 0,
      hasResult: false,
      resultFileCount: 0,
      customFields: {},
      activeCustomFieldIds: new Set<string>(),
    };

    const workflows = { load: vi.fn(async () => loadedWorkflow) };
    const subjectBatch = vi.fn(
      async () =>
        new Map([
          [
            'task-1',
            {
              workflowId: wfId,
              typeId: 'type-1',
              stageId: stageA,
              roles: new Set(['assignee']),
              bypassConditions: false,
              canOverrideGates: false,
              actsWithoutConditions: true,
              pressTransitionIds: new Set([trId]),
              activePress: {
                transitionId: trId,
                transitionName: 'В работу',
                pressed: 1,
                total: 3,
                canSubmit: true,
                myState: 'waiting' as const,
              },
              facts: baseFacts,
            },
          ],
          [
            'task-2',
            {
              workflowId: wfId,
              typeId: 'type-1',
              stageId: stageA,
              roles: new Set(['assignee']),
              bypassConditions: false,
              canOverrideGates: false,
              actsWithoutConditions: true,
              facts: baseFacts,
            },
          ],
        ]),
    );
    const adapters = { get: vi.fn(() => ({ subjectBatch })) };
    const conditions = { evaluateBatch: vi.fn(async () => new Map()) };

    const engine = new WorkflowEngine(
      workflows as never,
      adapters as never,
      {} as never,
      {} as never,
      conditions as never,
      {} as never,
      {} as never,
    );

    const bundles = await engine.availableBundleBatch({} as never, ['task-1', 'task-2'], 'task', {
      id: 'user-1',
      permissions: [],
    });

    expect(subjectBatch).toHaveBeenCalledTimes(1);
    expect(workflows.load).toHaveBeenCalledTimes(1);
    expect(bundles.get('task-1')?.transitions.map((t) => t.id)).toEqual([trId]);
    expect(bundles.get('task-1')?.pressTransitionIds.has(trId)).toBe(true);
    expect(bundles.get('task-1')?.activePress).toEqual({
      transitionId: trId,
      transitionName: 'В работу',
      pressed: 1,
      total: 3,
      canSubmit: true,
      myState: 'waiting',
    });
    expect(bundles.get('task-2')?.transitions.map((t) => t.id)).toEqual([trId]);
    expect(bundles.get('task-2')?.pressTransitionIds.size).toBe(0);
    expect(bundles.get('task-2')?.activePress).toBeUndefined();
  });
});
