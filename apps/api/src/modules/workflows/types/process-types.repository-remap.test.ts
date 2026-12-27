import { describe, expect, it, vi } from 'vitest';

import { ProcessTypesRepository } from './process-types.repository.js';

/**
 * Проверка ремапа ссылок при копировании маршрута и типа процесса (W1-07-1, #1920):
 * новый тип входящего письма должен перемапливать `typeId`, `typeIds`, `stageId` и
 * `transitionId` в правилах и переносить `readOnlyFields` стадий.
 */
describe('ProcessTypesRepository.copyWorkflow — ремап ссылок и readOnlyFields (W1-07-1, #1920)', () => {
  it('перемапливает typeId, typeIds, stageId, transitionId в правилах и переносит readOnlyFields стадий', async () => {
    const SRC_TYPE = '00000000-0000-4000-8000-000000000101';
    const NEW_TYPE = '00000000-0000-4000-8000-000000000102';
    const OTHER_TYPE = '00000000-0000-4000-8000-000000000199';
    const stageCreate = vi
      .fn()
      .mockResolvedValueOnce({ id: 'stage-copy-1' })
      .mockResolvedValueOnce({ id: 'stage-copy-2' });
    const transitionCreate = vi.fn(async () => ({ id: 'tr-copy-1' }));
    const workflow = {
      create: vi.fn(async () => ({ id: 'wf-copy' })),
      findUnique: vi.fn(async () => ({
        rules: [
          {
            id: 'rule-1',
            name: 'Все поручения с итогом',
            conditions: [
              {
                kind: 'records',
                query: {
                  subject: { kind: 'self' },
                  where: [
                    { kind: 'type_is', typeId: SRC_TYPE },
                    { kind: 'type_in', typeIds: [SRC_TYPE, OTHER_TYPE] },
                    { kind: 'stage_is', stageId: 's1' },
                  ],
                  quantifier: 'any',
                },
              },
            ],
            steps: [
              {
                kind: 'transition',
                target: { subject: { kind: 'self' } },
                to: { kind: 'button', typeId: SRC_TYPE, transitionId: 'tr-src-1' },
              },
            ],
          },
        ],
        startBranches: [],
      })),
      update: vi.fn(async (arg: { data: { rules: unknown[] } }) => arg),
    };
    const tx = {
      workflow,
      workflowStage: { create: stageCreate },
      workflowTransition: { create: transitionCreate },
      workflowAction: { create: vi.fn(async () => ({})) },
    };
    const repo = new ProcessTypesRepository({} as never);

    await repo.copyWorkflow(
      tx as never,
      {
        id: 'wf-src',
        stages: [
          {
            id: 's1',
            code: 'in_work',
            name: 'В работе',
            color: 'success',
            sortOrder: 0,
            systemState: 'active',
            outcome: null,
            resultIssued: false,
            readOnlyFields: ['description', 'cf.11111111-1111-4111-8111-111111111111'],
            isInitial: true,
            workflowId: 'wf-src',
          },
          {
            id: 's2',
            code: 'awaiting_close',
            name: 'Ждёт закрытия',
            color: 'warning',
            sortOrder: 1,
            systemState: 'active',
            outcome: null,
            resultIssued: false,
            readOnlyFields: [],
            isInitial: false,
            workflowId: 'wf-src',
          },
        ],
        transitions: [
          {
            id: 'tr-src-1',
            name: 'Ждёт закрытия',
            fromStageId: 's1',
            toStageId: 's2',
            display: 'menu',
            intent: 'service',
            sortOrder: 0,
            rules: { conditions: [], validators: [], steps: [] },
            form: { enabled: false, sections: [] },
          },
        ],
        actions: [],
      } as never,
      {
        name: 'Копия входящего',
        publishedById: 'user',
        kind: 'letter',
        sourceTypeId: SRC_TYPE,
        targetTypeId: NEW_TYPE,
      },
    );

    expect(stageCreate).toHaveBeenNthCalledWith(1, {
      data: expect.objectContaining({
        readOnlyFields: ['description', 'cf.11111111-1111-4111-8111-111111111111'],
      }),
    });
    const updateArg = workflow.update.mock.calls[0]![0] as {
      data: { rules: Array<Record<string, unknown>> };
    };
    const copiedRule = updateArg.data.rules[0] as {
      conditions: Array<{ query: { where: unknown[] } }>;
      steps: Array<{ to: { typeId: string; transitionId: string } }>;
    };
    expect(copiedRule.conditions[0]!.query.where).toEqual([
      { kind: 'type_is', typeId: NEW_TYPE },
      { kind: 'type_in', typeIds: [NEW_TYPE, OTHER_TYPE] },
      { kind: 'stage_is', stageId: 'stage-copy-1' },
    ]);
    expect(copiedRule.steps[0]!.to).toEqual({
      kind: 'button',
      typeId: NEW_TYPE,
      transitionId: 'tr-copy-1',
    });
  });
});
