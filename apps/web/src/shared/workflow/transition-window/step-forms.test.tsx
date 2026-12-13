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
      resourceTypeIds: [],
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
      resourceTypeIds: [],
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
    refs,
    onCommit,
  }: {
    definition: CustomFieldDefinition;
    value: unknown;
    refs?: { id: string; name: string }[];
    onCommit: (v: unknown, committedRefs?: { kind: string; id: string; name: string }[]) => void;
  }) => (
    <div>
      <input
        aria-label={definition.name}
        value={typeof value === 'string' ? value : ''}
        onChange={(e) =>
          onCommit(
            e.target.value || null,
            e.target.value
              ? [{ kind: 'dictionary_item', id: e.target.value, name: `Имя:${e.target.value}` }]
              : [],
          )
        }
      />
      <span data-testid={`refs-${definition.id}`}>{(refs ?? []).map((r) => r.name).join(',')}</span>
    </div>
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
    // Переданные из onCommit refs сохраняются и возвращаются в CustomFieldEditor.
    expect(screen.getByTestId(`refs-${F_TEXT}`).textContent).toContain('Имя:ООО Тест');
  });

  it('StepTaskForm учитывает hideTitle, подписи/обязательность системных слотов и сохраняет refs', () => {
    const form: NonNullable<StepInputDescriptor['form']> = {
      typeId: 'type-1',
      creation: {
        hideTitle: true,
        fields: [
          { key: 'description', label: 'Что меняем', required: true, preset: null },
          { key: `cf.${F_TEXT}`, label: null, required: true, preset: null },
        ],
        chips: [],
      },
      defaults: { title: 'Авто', customFields: {} },
    };

    expect(stepTaskValue(form, { customFields: { [F_TEXT]: 'X' } }).customFields).toEqual({
      [F_TEXT]: 'X',
    });
    expect(isStepTaskFormComplete(form, {})).toBe(false);
    // Без обязательного системного поля description форма не полна.
    expect(isStepTaskFormComplete(form, { customFields: { [F_TEXT]: 'Заполнено' } })).toBe(false);
    expect(
      isStepTaskFormComplete(form, {
        description: 'Меняем вентиляцию',
        customFields: { [F_TEXT]: 'Заполнено' },
      }),
    ).toBe(true);
    // При `assigneeRequired = true` (шаблон с `assignee: { kind: 'ask' }`) без исполнителя форма не полна.
    expect(
      isStepTaskFormComplete(
        form,
        { description: 'Меняем вентиляцию', customFields: { [F_TEXT]: 'Заполнено' } },
        true,
      ),
    ).toBe(false);
    expect(
      isStepTaskFormComplete(
        form,
        {
          description: 'Меняем вентиляцию',
          assigneeId: 'u-1',
          customFields: { [F_TEXT]: 'Заполнено' },
        },
        true,
      ),
    ).toBe(true);

    const onChange = vi.fn();
    wrap(<StepTaskForm form={form} task={{}} disabled={false} onChange={onChange} />);
    expect(screen.queryByDisplayValue('Авто')).toBeNull();
    expect(screen.getByText('Что меняем')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Получатель'), { target: { value: 'Причина' } });
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ customFields: { [F_TEXT]: 'Причина' } }),
    );
    expect(screen.getByTestId(`refs-${F_TEXT}`).textContent).toContain('Имя:Причина');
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

  it('очистка предзаполненного поля из defaults не воскрешает дефолт в StepTaskForm и StepRegistryForm', () => {
    const taskForm: NonNullable<StepInputDescriptor['form']> = {
      typeId: 'type-1',
      creation: {
        hideTitle: true,
        fields: [{ key: `cf.${F_TEXT}`, label: null, required: true, preset: null }],
        chips: [],
      },
      defaults: { title: 'Авто', customFields: { [F_TEXT]: 'Дефолт' } },
    };
    expect(isStepTaskFormComplete(taskForm, undefined)).toBe(true);
    // Очистка кастомного поля (customFields: {}) должна оставить поле пустым.
    expect(stepTaskValue(taskForm, { customFields: {} }).customFields).toEqual({});
    expect(isStepTaskFormComplete(taskForm, { customFields: {} })).toBe(false);

    const regWithDefault = { ...registryForm, defaults: { [F_TEXT]: 'Дефолт' } };
    expect(isRegistryFormComplete(regWithDefault, undefined)).toBe(true);
    expect(isRegistryFormComplete(regWithDefault, {})).toBe(false);
  });
});
