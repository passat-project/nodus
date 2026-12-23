import { describe, expect, it, vi } from 'vitest';
import { customFieldKey, type StepFieldWrite } from '@nodus/contracts';

import { formulaFieldIds } from './step-runner.registries-helpers.js';
import { stepWriteValues } from './step-write-values.js';

/** Тесты вычисления значений шага: `today`, `self_ref`, `previous_step_record` (#557). */

const F_DATE = '55700000-0000-4000-8000-000000000012';
const F_SELF = '55700000-0000-4000-8000-000000000021';
const F_PREV = '55700000-0000-4000-8000-000000000010';
const NODE_ID = '00000000-0000-4000-8000-0000000000a1';
const TASK_ID = '00000000-0000-4000-8000-0000000000b2';
const ACTOR_ID = '00000000-0000-4000-8000-0000000000c3';

describe('stepWriteValues: today, self_ref, previous_step_record (#557)', () => {
  const deps = {
    registry: {
      definitions: vi.fn(async () => [
        { id: F_DATE, type: 'date' },
        { id: F_SELF, type: 'node' },
        { id: F_PREV, type: 'task' },
      ]),
    } as never,
    cells: { evaluate: vi.fn() } as never,
    fail: vi.fn(async (reason: string) => new Error(reason)),
  };

  it('вычисляет сегодняшнюю дату компании, ссылку на хост и задачу из предыдущего шага', async () => {
    const writes: StepFieldWrite[] = [
      { field: customFieldKey(F_DATE), value: { kind: 'today' } },
      { field: customFieldKey(F_SELF), value: { kind: 'self_ref' } },
      { field: customFieldKey(F_PREV), value: { kind: 'previous_step_record' } },
    ];

    const out = await stepWriteValues(deps, {} as never, writes, {
      host: { kind: 'node', id: NODE_ID },
      actor: { id: ACTOR_ID, permissions: [] },
      state: { lastCreatedTask: { id: TASK_ID, kind: 'task' } } as never,
    });

    expect(out.customFields?.[F_DATE]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(out.customFields?.[F_SELF]).toBe(NODE_ID);
    expect(out.customFields?.[F_PREV]).toBe(TASK_ID);
    // В trustedFieldIds попадают только системно-гарантированные ссылки (`self_ref`, `previous_step_record`).
    expect(formulaFieldIds(writes)).toEqual([F_SELF, F_PREV]);
  });

  it('отклоняет previous_step_record, если предыдущий шаг не создал задачу', async () => {
    const writes: StepFieldWrite[] = [
      { field: customFieldKey(F_PREV), value: { kind: 'previous_step_record' } },
    ];

    await expect(
      stepWriteValues(deps, {} as never, writes, {
        host: { kind: 'node', id: NODE_ID },
        actor: { id: ACTOR_ID, permissions: [] },
      }),
    ).rejects.toThrow('field_invalid');
  });
});
