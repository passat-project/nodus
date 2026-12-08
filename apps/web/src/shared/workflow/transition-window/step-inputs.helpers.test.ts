import { describe, expect, it } from 'vitest';
import type { StepInputDescriptor } from '@nodus/contracts';

import { initStepInputs, stepInputsComplete } from './step-inputs.helpers.js';

/** Базовый дескриптор шага без лишних блоков для unit-тестов. */
function makeDescriptor(overrides: Partial<StepInputDescriptor>): StepInputDescriptor {
  return {
    stepId: 'scheme_edge:e1',
    templateName: 'Работа по кнопке',
    picks: null,
    assignee: 'editable',
    defaultAssignee: null,
    folder: false,
    projectId: null,
    pickPeople: false,
    rows: false,
    rowDefaults: null,
    form: null,
    ...overrides,
  };
}

describe('step-inputs.helpers (#38 п.4, п.8)', () => {
  it('initStepInputs предвыбирает только defaultChecked и пропускает уже выданные (issued)', () => {
    const desc = makeDescriptor({
      picks: [
        {
          value: 'f1',
          label: 'Папка 1',
          assignee: { id: 'u1', name: 'Иван' },
          issued: null,
          defaultChecked: true,
        },
        {
          value: 'f2',
          label: 'Папка 2',
          assignee: { id: 'u2', name: 'Пётр' },
          issued: { taskId: 't1', name: 'Уже выдано' },
          defaultChecked: true,
        },
        {
          value: 'f3',
          label: 'Папка 3',
          assignee: null,
          issued: null,
          defaultChecked: false,
        },
      ],
    });
    const initial = initStepInputs([desc]);
    expect(initial['scheme_edge:e1']?.picks).toEqual(['f1']);
    expect(stepInputsComplete([desc], initial)).toBe(true);
  });

  it('stepInputsComplete для pickPeople требует выбранных сотрудников и (если assignee != null) исполнителя', () => {
    const descWithRole = makeDescriptor({
      pickPeople: true,
      assignee: 'required',
      defaultAssignee: null,
    });
    expect(stepInputsComplete([descWithRole], {})).toBe(false);
    expect(stepInputsComplete([descWithRole], { 'scheme_edge:e1': { picks: ['u1'] } })).toBe(false);
    expect(
      stepInputsComplete([descWithRole], {
        'scheme_edge:e1': { picks: ['u1'], assignees: { '': 'u2' } },
      }),
    ).toBe(true);

    const descAssignToPicked = makeDescriptor({
      pickPeople: true,
      assignee: null,
      defaultAssignee: null,
    });
    expect(stepInputsComplete([descAssignToPicked], { 'scheme_edge:e1': { picks: ['u1'] } })).toBe(
      true,
    );
  });
});
