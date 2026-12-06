// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CustomFieldDefinition, StepInputDescriptor } from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildExecuteBody } from './build-execute-body.js';
import { isRegistryFormComplete, StepRegistryForm } from './step-registry-form.js';
import { isStepTaskFormComplete, StepTaskForm, stepTaskValue } from './step-task-form.js';

const F_TEXT = '55700000-0000-4000-8000-000000000024';
const F_LOCKED = '55700000-0000-4000-8000-000000000021';
const F_COUNTER = '55700000-0000-4000-8000-000000000020';
const REG_ID = '55700000-0000-4000-8200-000000000002';

const mockDefs: CustomFieldDefinition[] = [
  {
    id: F_TEXT,
    number: 1,
    type: 'text',
    name: 'Получатель',
    hint: null,
    settings: {},
    dictionary: null,
    defaultValue: null,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: false,
    companyValue: null,
    bindings: {
      processTypeIds: ['pt-1'],
      projectTypeIds: [],
      nodeKindIds: [],
      registryIds: [REG_ID],
      employeeCard: false,
    },
    sortOrder: 0,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  {
    id: F_COUNTER,
    number: 2,
    type: 'counter',
    name: 'Номер',
    hint: null,
    settings: {},
    dictionary: null,
    defaultValue: null,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: false,
    companyValue: null,
    bindings: {
      processTypeIds: ['pt-1'],
      projectTypeIds: [],
      nodeKindIds: [],
      registryIds: [REG_ID],
      employeeCard: false,
    },
    sortOrder: 1,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
];

vi.mock('../../custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: mockDefs }),
}));

vi.mock('../../custom-fields/value-editor.js', () => ({
  CustomFieldEditor: ({
    definition,
    value,
    onCommit,
  }: {
    definition: CustomFieldDefinition;
    value: unknown;
    onCommit: (v: unknown) => void;
  }) => (
    <input
      aria-label={definition.name}
      value={typeof value === 'string' ? value : ''}
      onChange={(e) => onCommit(e.target.value || null)}
    />
  ),
}));

vi.mock('../../ui/people-field.js', () => ({
  PeopleField: ({ ariaLabel, onToggle }: { ariaLabel: string; onToggle: (id: string) => void }) => (
    <button type="button" onClick={() => onToggle('u-1')}>
      {ariaLabel}
    </button>
  ),
}));

function wrap(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

describe('Формы шагов окна перехода/действия (#557, #856)', () => {
  afterEach(() => cleanup());
  const registryForm: NonNullable<StepInputDescriptor['registryForm']> = {
    registryId: REG_ID,
    registryName: 'Накладные',
    form: {
      fields: [
        { fieldId: F_TEXT, state: 'required' },
        { fieldId: F_LOCKED, state: 'required' },
        { fieldId: F_COUNTER, state: 'optional' },
      ],
    },
    lockedFieldIds: [F_LOCKED],
    defaults: {},
  };

  it('StepRegistryForm проверяет обязательные поля (кроме lockedFieldIds), скрывает счётчики и коммитит ввод', () => {
    expect(isRegistryFormComplete(registryForm, {})).toBe(false);
    expect(isRegistryFormComplete(registryForm, { [F_TEXT]: 'Заказчик' })).toBe(true);

    const onChange = vi.fn();
    wrap(
      <StepRegistryForm
        registryForm={registryForm}
        values={{}}
        disabled={false}
        onChange={onChange}
      />,
    );

    expect(screen.queryByLabelText('Номер')).toBeNull();
    const input = screen.getByLabelText('Получатель');
    fireEvent.change(input, { target: { value: 'ООО Тест' } });
    expect(onChange).toHaveBeenCalledWith({ [F_TEXT]: 'ООО Тест' });
  });

  it('StepTaskForm учитывает hideTitle, обязательные cf.* поля и позволяет редактировать атрибуты', () => {
    const form: NonNullable<StepInputDescriptor['form']> = {
      typeId: 'type-1',
      creation: {
        hideTitle: true,
        fields: [{ key: `cf.${F_TEXT}`, label: null, required: true, preset: null }],
        chips: [],
      },
      defaults: { title: 'Авто', customFields: {} },
    };

    expect(stepTaskValue(form, { customFields: { [F_TEXT]: 'X' } }).customFields).toEqual({
      [F_TEXT]: 'X',
    });
    expect(isStepTaskFormComplete(form, {})).toBe(false);
    expect(isStepTaskFormComplete(form, { customFields: { [F_TEXT]: 'Заполнено' } })).toBe(true);

    const onChange = vi.fn();
    wrap(<StepTaskForm form={form} task={{}} disabled={false} onChange={onChange} />);
    expect(screen.queryByDisplayValue('Авто')).toBeNull();
    fireEvent.change(screen.getByLabelText('Получатель'), { target: { value: 'Причина' } });
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ customFields: { [F_TEXT]: 'Причина' } }),
    );
  });

  it('buildExecuteBody включает endDate при изменении или при наличии формулы', () => {
    const body = buildExecuteBody({
      sections: [
        { kind: 'fields', fields: ['endDate'], elements: [], gateKeys: [], origin: 'form' },
      ],
      context: {
        fields: {
          description: '',
          deadline: null,
          endDate: null,
          assigneeId: null,
          plannedMinutes: null,
          customFields: {},
          letter: { resolution: '' },
        },
        spentMinutes: 0,
        result: null,
      } as never,
      draft: {
        fields: {
          description: '',
          deadline: null,
          endDate: '2026-12-31T00:00:00.000Z',
          assigneeId: null,
          plannedMinutes: null,
          customFields: {},
          letter: { resolution: '' },
        },
        time: { minutes: '', date: '', comment: '' },
        result: { text: '', attachments: [], messageIds: [] },
        comment: '',
        steps: {},
      } as never,
    });
    expect(body.form?.fields?.endDate).toBe('2026-12-31T00:00:00.000Z');
  });
});
