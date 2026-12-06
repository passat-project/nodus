import { describe, expect, it } from 'vitest';

import { workflowTransitionRulesSchema } from './workflow.schemas.js';
import { STEP_LIMITS, workflowStepSchema } from './workflow-steps.schemas.js';

/** #634: каталог шагов и совместимость старых черновиков (`postFunctions`). */

describe('шаги кнопки — схема (#634)', () => {
  it('старый черновик с postFunctions читается как steps', () => {
    const rules = workflowTransitionRulesSchema.parse({
      postFunctions: [{ kind: 'assign_number' }],
    });
    expect(rules.steps).toEqual([{ kind: 'assign_number' }]);
    expect('postFunctions' in rules).toBe(false);
  });

  it('при обоих полях побеждает steps', () => {
    const rules = workflowTransitionRulesSchema.parse({
      steps: [{ kind: 'set_fields', target: { subject: { kind: 'self' } }, writes: [] }],
      postFunctions: [{ kind: 'assign_number' }],
    });
    expect(rules.steps.map((step) => step.kind)).toEqual(['set_fields']);
  });

  it('больше STEP_LIMITS.steps шагов — ошибка схемы', () => {
    const many = Array.from({ length: STEP_LIMITS.steps + 1 }, () => ({ kind: 'assign_number' }));
    expect(workflowTransitionRulesSchema.safeParse({ steps: many }).success).toBe(false);
    expect(
      workflowTransitionRulesSchema.safeParse({ steps: many.slice(0, STEP_LIMITS.steps) }).success,
    ).toBe(true);
  });

  it('for_each не принимает вложенный for_each', () => {
    const nested = {
      kind: 'for_each',
      target: { subject: { kind: 'subtasks' } },
      steps: [
        {
          kind: 'for_each',
          target: { subject: { kind: 'subtasks' } },
          steps: [],
        },
      ],
    };
    expect(workflowStepSchema.safeParse(nested).success).toBe(false);
  });
});
