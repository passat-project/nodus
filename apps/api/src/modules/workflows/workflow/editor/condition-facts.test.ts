import { describe, expect, it, vi } from 'vitest';
import type { WorkflowDocument } from '@nodus/contracts';

import { conditionFactsOf } from './condition-facts.js';

/**
 * Факты общей выборки (#635) для публикации: предикат type_is из условия
 * шага — такой же источник типа, как условие кнопки или правила (#448/#634).
 * Без этого стадии типа из шагового условия не загружались бы, и живой
 * stage_is получал бы ложную ошибку `condition_stage_unknown`.
 */

const TYPE = '11111111-1111-4111-8111-111111111111';
const TYPE_FROM_STEP = '22222222-2222-4222-8222-222222222222';
const TYPE_FROM_NESTED = '33333333-3333-4333-8333-333333333333';
const WORKFLOW = '00000000-0000-4000-8000-0000000000f1';
const STAGE = '00000000-0000-4000-8000-0000000000d1';

function deps() {
  const types = {
    list: vi.fn(async () => [{ id: TYPE }]),
    workflowIdOf: vi.fn(async (typeId: string) => `${WORKFLOW}-${typeId}`),
  };
  const workflows = { findStages: vi.fn(async () => [{ id: STAGE }]) };
  const nodeKinds = { nodeKinds: vi.fn(async () => []) };
  return { types, workflows, nodeKinds };
}

const selection = (typeId: string) => ({
  kind: 'records',
  query: {
    subject: { kind: 'self' },
    where: [{ kind: 'type_is', typeId }],
    quantifier: 'all',
  },
});

const stepWithCondition = (typeId: string, extra: Record<string, unknown> = {}) => ({
  kind: 'set_fields',
  condition: selection(typeId),
  target: { subject: { kind: 'self' }, where: [] },
  writes: [{ field: 'priority', value: { kind: 'value', value: 'high' } }],
  ...extra,
});

const docWith = (parts: Record<string, unknown>): WorkflowDocument =>
  ({ stages: [], transitions: [], actions: [], rules: [], ...parts }) as WorkflowDocument;

describe('conditionFactsOf — type_is из условий шагов (#448/#634)', () => {
  it('условие шага кнопки-перехода грузит стадии своего типа', async () => {
    const made = deps();
    const document = docWith({
      transitions: [
        {
          id: 't1',
          rules: { conditions: [], validators: [], steps: [stepWithCondition(TYPE_FROM_STEP)] },
        },
      ],
    });

    const facts = await conditionFactsOf(made as never, document);

    expect(made.types.workflowIdOf).toHaveBeenCalledWith(TYPE_FROM_STEP);
    expect([...facts.conditionStageFacts.keys()]).toEqual([TYPE_FROM_STEP]);
    expect(facts.conditionStageFacts.get(TYPE_FROM_STEP)).toEqual(new Set([STAGE]));
  });

  it('условие шага действия — тот же источник типа', async () => {
    const made = deps();
    const document = docWith({
      actions: [
        {
          id: 'a1',
          rules: { conditions: [], validators: [], steps: [stepWithCondition(TYPE_FROM_STEP)] },
        },
      ],
    });

    const facts = await conditionFactsOf(made as never, document);

    expect([...facts.conditionStageFacts.keys()]).toEqual([TYPE_FROM_STEP]);
  });

  it('условие шага правила и вложенного «для каждой записи» — тоже', async () => {
    const made = deps();
    const document = docWith({
      rules: [
        {
          id: 'r1',
          conditions: [selection(TYPE)],
          steps: [
            stepWithCondition(TYPE_FROM_STEP),
            {
              kind: 'for_each',
              condition: null,
              target: { subject: { kind: 'project_tasks' }, where: [] },
              steps: [stepWithCondition(TYPE_FROM_NESTED)],
            },
          ],
        },
      ],
    });

    const facts = await conditionFactsOf(made as never, document);

    expect([...facts.conditionStageFacts.keys()]).toEqual([TYPE, TYPE_FROM_STEP, TYPE_FROM_NESTED]);
    expect(made.workflows.findStages).toHaveBeenCalledTimes(3);
  });

  it('без условий в шагах набор типов прежний (условия и проверки владельцев)', async () => {
    const made = deps();
    const document = docWith({
      transitions: [
        {
          id: 't1',
          rules: {
            conditions: [selection(TYPE)],
            validators: [{ kind: 'records', title: 'Проверка', query: selection(TYPE).query }],
            steps: [stepWithCondition(TYPE_FROM_STEP, { condition: null })],
          },
        },
      ],
    });

    const facts = await conditionFactsOf(made as never, document);

    expect([...facts.conditionStageFacts.keys()]).toEqual([TYPE]);
    expect(made.workflows.findStages).toHaveBeenCalledTimes(1);
  });
});
