import { describe, expect, it, vi } from 'vitest';

import { ProcessTypesRepository } from './process-types.repository.js';

/**
 * Копия привязок атрибутов при копировании типа (#432; #631 — таблица
 * `field_bindings`): копия типа работает как оригинал — окна
 * скопированного маршрута ссылаются на те же атрибуты; пустой набор —
 * без записи.
 */

const FROM = '00000000-0000-4000-8000-000000000901';
const TO = '00000000-0000-4000-8000-000000000902';
const F1 = '00000000-0000-4000-8000-000000000903';
const F2 = '00000000-0000-4000-8000-000000000904';

describe('ProcessTypesRepository.copyTypeBindings (#432, #631)', () => {
  it('привязки основы переносятся на новый тип как process_type с формулой и нумерацией (BIZ-10)', async () => {
    const formula = { kind: 'literal', value: 42 };
    const fieldBinding = {
      findMany: vi.fn(async () => [
        { definitionId: F1, defaultFormula: formula, numberOnCreate: true },
        { definitionId: F2, defaultFormula: null, numberOnCreate: false },
      ]),
      createMany: vi.fn(async () => ({ count: 2 })),
    };
    const tx = { fieldBinding };
    const repo = new ProcessTypesRepository({} as never);

    await repo.copyTypeBindings(tx as never, FROM, TO);

    expect(fieldBinding.findMany).toHaveBeenCalledWith({
      where: { targetKind: 'process_type', targetId: FROM },
      select: { definitionId: true, defaultFormula: true, numberOnCreate: true },
    });
    expect(fieldBinding.createMany).toHaveBeenCalledWith({
      data: [
        {
          definitionId: F1,
          targetKind: 'process_type',
          targetId: TO,
          defaultFormula: formula,
          numberOnCreate: true,
        },
        { definitionId: F2, targetKind: 'process_type', targetId: TO, numberOnCreate: false },
      ],
      skipDuplicates: true,
    });
  });

  it('у основы нет привязок — записи не будет', async () => {
    const fieldBinding = {
      findMany: vi.fn(async () => []),
      createMany: vi.fn(),
    };
    const repo = new ProcessTypesRepository({} as never);
    await repo.copyTypeBindings({ fieldBinding } as never, FROM, TO);
    expect(fieldBinding.createMany).not.toHaveBeenCalled();
  });

  it('копия маршрута переносит настройку сбора press (#434)', async () => {
    const created = { id: 'wf-copy' };
    const transitionCreate = vi.fn(async () => ({}));
    const tx = {
      workflow: { create: vi.fn(async () => created) },
      workflowStage: { create: vi.fn(async () => ({ id: 'stage-copy' })) },
      workflowTransition: { create: transitionCreate },
    };
    const press = {
      sources: [{ kind: 'coexecutors' }],
      quorum: { kind: 'all' },
      order: 'parallel',
      excludeAuthor: true,
    };
    const source = {
      stages: [
        {
          id: 'stage-src',
          name: 'В работе',
          color: 'success',
          sortOrder: 0,
          systemState: 'active',
          outcome: null,
          isInitial: true,
        },
      ],
      transitions: [
        {
          id: 'tr-src',
          name: 'Завершить',
          fromStageId: 'stage-src',
          toStageId: 'stage-src',
          display: 'primary',
          intent: 'action',
          sortOrder: 0,
          rules: { conditions: [], validators: [], steps: [] },
          form: { enabled: false, sections: [] },
          press,
        },
      ],
    };
    const repo = new ProcessTypesRepository({} as never);
    await repo.copyWorkflow(tx as never, source as never, {
      name: 'Копия',
      publishedById: FROM,
      kind: 'task',
    });
    expect(transitionCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ press }),
    });
  });
});

describe('ProcessTypesRepository.copyWorkflow — действия (#633)', () => {
  it('копия типа переносит действия с перемапленным статусом', async () => {
    const workflow = { create: vi.fn(async () => ({ id: 'wf-copy' })) };
    const workflowStage = { create: vi.fn(async () => ({ id: 'stage-copy' })) };
    const workflowTransition = { create: vi.fn(async () => ({})) };
    const workflowAction = { create: vi.fn(async () => ({})) };
    const tx = { workflow, workflowStage, workflowTransition, workflowAction };
    const repo = new ProcessTypesRepository({} as never);

    await repo.copyWorkflow(
      tx as never,
      {
        id: 'wf',
        stages: [
          {
            id: 's1',
            code: null,
            name: 'В работе',
            color: 'success',
            sortOrder: 0,
            systemState: 'active',
            outcome: null,
            isInitial: true,
            workflowId: 'wf',
          },
        ],
        transitions: [],
        actions: [
          {
            id: 'a1',
            name: 'Запросить уточнение',
            stageId: 's1',
            display: 'button',
            sortOrder: 0,
            rules: { conditions: [], validators: [], steps: [{ kind: 'assign_number' }] },
            form: { enabled: false, sections: [] },
          },
        ],
      } as never,
      { name: 'Копия', publishedById: 'user', kind: 'task' },
    );

    expect(workflowAction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workflowId: 'wf-copy',
        name: 'Запросить уточнение',
        stageId: 'stage-copy',
        display: 'button',
        rules: { conditions: [], validators: [], steps: [{ kind: 'assign_number' }] },
      }),
    });
  });

  it('BIZ-10: копия маршрута переносит workflows.rules с ремапом stageId/toStageId и свежим UUID', async () => {
    const workflow = {
      create: vi.fn(async () => ({ id: 'wf-copy' })),
      findUnique: vi.fn(async () => ({
        rules: [
          {
            id: 'old-rule-id',
            trigger: { kind: 'stage_entered', stageId: 's1' },
            actions: [{ kind: 'move_stage', toStageId: 's1' }, 'plain-item'],
          },
          'raw-primitive',
        ],
      })),
      update: vi.fn(async (arg: { where: { id: string }; data: { rules: unknown[] } }) => arg),
    };
    const tx = {
      workflow,
      workflowStage: { create: vi.fn(async () => ({ id: 'stage-copy' })) },
      workflowTransition: { create: vi.fn(async () => ({})) },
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
            code: null,
            name: 'В работе',
            color: 'success',
            sortOrder: 0,
            systemState: 'active',
            outcome: null,
            isInitial: true,
            workflowId: 'wf-src',
          },
        ],
        transitions: [],
        actions: [],
      } as never,
      { name: 'Копия', publishedById: 'user', kind: 'task' },
    );

    expect(workflow.update).toHaveBeenCalledTimes(1);
    const updateArg = workflow.update.mock.calls[0]![0] as {
      where: { id: string };
      data: { rules: unknown[] };
    };
    expect(updateArg.where).toEqual({ id: 'wf-copy' });
    const firstRule = updateArg.data.rules[0] as {
      id: string;
      trigger: { stageId: string };
      actions: unknown[];
    };
    expect(firstRule.id).not.toBe('old-rule-id');
    expect(firstRule.trigger.stageId).toBe('stage-copy');
    expect(firstRule.actions[0]).toEqual({ kind: 'move_stage', toStageId: 'stage-copy' });
    expect(updateArg.data.rules[1]).toBe('raw-primitive');
  });
});
