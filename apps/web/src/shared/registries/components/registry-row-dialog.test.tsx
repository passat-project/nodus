// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_CUSTOM_FIELD_BINDINGS,
  ErrorCode,
  errorMessages,
  ui,
  type CustomFieldDefinition,
  type Registry,
  type RegistryRow,
} from '@nodus/contracts';

import { ApiError } from '../../api-client.js';

const mocks = vi.hoisted(() => ({
  createMutateAsync: vi.fn(),
  updateMutateAsync: vi.fn(),
}));

vi.mock('../api/registries-api.js', () => ({
  useCreateRegistryRow: () => ({ mutateAsync: mocks.createMutateAsync, isPending: false }),
  useUpdateRegistryRow: () => ({ mutateAsync: mocks.updateMutateAsync, isPending: false }),
}));

vi.mock('../../custom-fields/value-editor.js', () => ({
  CustomFieldEditor: ({
    definition,
    value,
    disabled,
    onCommit,
  }: {
    definition: CustomFieldDefinition;
    value?: string | number | boolean | string[];
    disabled?: boolean;
    onCommit: (val: string | null) => void;
  }) => (
    <input
      aria-label={definition.name}
      data-testid={`editor-${definition.id}`}
      disabled={Boolean(disabled)}
      value={typeof value === 'string' ? value : ''}
      onChange={(e) => onCommit(e.target.value)}
    />
  ),
}));

import { RegistryRowDialog } from './registry-row-dialog.js';

const REG_ID = '11111111-1111-4111-8111-111111111111';
const TEXT_ID = '22222222-2222-4222-8222-222222222222';
const COUNTER_ID = '33333333-3333-4333-8333-333333333333';
const FORMULA_ID = '44444444-4444-4444-8444-444444444444';
const HIDDEN_ID = '55555555-5555-4555-8555-555555555555';
const EMPTY_RULE = { mode: 'all' as const, roleIds: [], departmentIds: [], userIds: [] };

/** Базовая заготовка определения портального атрибута. */
function makeDef(
  id: string,
  number: number,
  name: string,
  extra: Partial<CustomFieldDefinition> = {},
): CustomFieldDefinition {
  return {
    id,
    number,
    type: 'text',
    name,
    hint: null,
    settings: {},
    dictionary: null,
    defaultValue: null,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: false,
    companyValue: null,
    bindings: { ...EMPTY_CUSTOM_FIELD_BINDINGS, registryIds: [REG_ID] },
    sortOrder: number,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  };
}

const DEFS: CustomFieldDefinition[] = [
  makeDef(COUNTER_ID, 1, 'Регистрационный номер', { type: 'counter' }),
  makeDef(TEXT_ID, 2, 'Наименование'),
  makeDef(FORMULA_ID, 3, 'Вычисляемое поле', {
    bindingFormulas: { [REG_ID]: { kind: 'literal', value: 'x' } },
  }),
  makeDef(HIDDEN_ID, 4, 'Скрытое поле'),
];

const REGISTRY_BASE: Registry = {
  id: REG_ID,
  name: 'Журнал записей',
  description: null,
  icon: null,
  color: null,
  titleFieldId: null,
  access: { view: EMPTY_RULE, create: EMPTY_RULE, edit: EMPTY_RULE, delete: EMPTY_RULE },
  form: {
    fields: [
      { id: 'h-1', kind: 'heading', text: 'Основные сведения' },
      { fieldId: COUNTER_ID, state: 'optional', width: 'half' },
      { fieldId: TEXT_ID, state: 'required', width: 'full' },
      { fieldId: FORMULA_ID, state: 'optional', width: 'half' },
      { fieldId: HIDDEN_ID, state: 'hidden', width: 'full' },
    ],
  },
  archivedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  viewer: { canView: true, canCreate: true, canEdit: true, canDelete: true, canManage: true },
};

const ROW_FIXTURE: RegistryRow = {
  id: '66666666-6666-4666-8666-666666666666',
  registryId: REG_ID,
  projectId: null,
  nodeId: null,
  taskId: null,
  letterId: null,
  context: { project: null, node: null, task: null, letter: null },
  customFields: {
    [COUNTER_ID]: '01-26',
    [TEXT_ID]: 'Исходная запись',
    [FORMULA_ID]: 'авто',
  },
  customFieldRefs: [],
  displayTitle: '01-26',
  createdBy: { id: '77777777-7777-4777-8777-777777777777', displayName: 'Иванов', avatarUrl: null },
  createdAt: '2026-01-02T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
};

afterEach(() => {
  cleanup();
  mocks.createMutateAsync.mockReset();
  mocks.updateMutateAsync.mockReset();
});

describe('RegistryRowDialog (#636)', () => {
  it('открывается на создание, показывает подсказку счётчика, блокирует формулу и отправляет createRow с defaultContext', async () => {
    mocks.createMutateAsync.mockResolvedValueOnce(ROW_FIXTURE);
    const onClose = vi.fn();

    render(
      <RegistryRowDialog
        open
        registry={REGISTRY_BASE}
        definitions={DEFS}
        row={null}
        defaultContext={{ projectId: '88888888-8888-4888-8888-888888888888', taskId: null }}
        onClose={onClose}
      />,
    );

    expect(screen.getByText(ui.registries.rowDialog.createTitle)).toBeTruthy();
    expect(screen.getByText('Основные сведения')).toBeTruthy();
    expect(screen.getByText(ui.registries.rowDialog.numberAutoHint)).toBeTruthy();
    expect(screen.getByText('*')).toBeTruthy();
    expect(screen.queryByLabelText('Скрытое поле')).toBeNull();

    const formulaInput = screen.getByTestId(`editor-${FORMULA_ID}`) as HTMLInputElement;
    expect(formulaInput.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('Наименование'), { target: { value: 'Новая запись' } });
    fireEvent.click(screen.getByRole('button', { name: ui.registries.addRow }));

    await waitFor(() => {
      expect(mocks.createMutateAsync).toHaveBeenCalledWith({
        projectId: '88888888-8888-4888-8888-888888888888',
        nodeId: null,
        taskId: null,
        letterId: null,
        customFields: { [TEXT_ID]: 'Новая запись' },
        confirmEmptyNumberParts: false,
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('в режиме редактирования показывает read-only счётчик/формулу и отправляет только изменяемые поля в updateRow', async () => {
    mocks.updateMutateAsync.mockResolvedValueOnce(ROW_FIXTURE);
    const onClose = vi.fn();

    render(
      <RegistryRowDialog
        open
        registry={REGISTRY_BASE}
        definitions={DEFS}
        row={ROW_FIXTURE}
        onClose={onClose}
      />,
    );

    expect(screen.getByText(ui.registries.rowDialog.editTitle)).toBeTruthy();
    expect((screen.getByTestId(`editor-${COUNTER_ID}`) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByTestId(`editor-${FORMULA_ID}`) as HTMLInputElement).disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('Наименование'), { target: { value: 'Обновлено' } });
    fireEvent.click(screen.getByRole('button', { name: ui.common.save }));

    await waitFor(() => {
      expect(mocks.updateMutateAsync).toHaveBeenCalledWith({
        rowId: ROW_FIXTURE.id,
        body: { customFields: { [TEXT_ID]: 'Обновлено' } },
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('обрабатывает ошибки обязательных полей и подтверждение пустого сегмента номера', async () => {
    mocks.createMutateAsync
      .mockRejectedValueOnce(
        new ApiError(ErrorCode.REGISTRY_FIELDS_REQUIRED, 'Required', 422, { fields: [TEXT_ID] }),
      )
      .mockRejectedValueOnce(
        new ApiError(ErrorCode.NUMBER_SEGMENT_EMPTY, 'Empty segment', 409, { missing: ['Индекс'] }),
      )
      .mockResolvedValueOnce(ROW_FIXTURE);

    const onClose = vi.fn();
    render(
      <RegistryRowDialog
        open
        registry={REGISTRY_BASE}
        definitions={DEFS}
        row={null}
        onClose={onClose}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: ui.registries.addRow }));
    await waitFor(() => {
      expect(
        screen.getByText(`${errorMessages.REGISTRY_FIELDS_REQUIRED}: Наименование`),
      ).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: ui.registries.addRow }));
    await waitFor(() => {
      expect(screen.getByText(`${errorMessages.NUMBER_SEGMENT_EMPTY}: Индекс`)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: ui.common.save }));
    await waitFor(() => {
      expect(mocks.createMutateAsync).toHaveBeenLastCalledWith(
        expect.objectContaining({ confirmEmptyNumberParts: true }),
      );
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('CTR-04: извлекает имена пустых сегментов из серверного формата details.segments', async () => {
    mocks.createMutateAsync
      .mockRejectedValueOnce(
        new ApiError(ErrorCode.NUMBER_SEGMENT_EMPTY, 'Empty segment', 409, {
          fieldId: 'f-1',
          fieldName: 'Номер',
          segments: [{ name: 'Код объекта' }, { name: 'Раздел' }],
          example: '2026-001',
        }),
      )
      .mockResolvedValueOnce(ROW_FIXTURE);

    const onClose = vi.fn();
    render(
      <RegistryRowDialog
        open
        registry={REGISTRY_BASE}
        definitions={DEFS}
        row={null}
        onClose={onClose}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: ui.registries.addRow }));
    await waitFor(() => {
      expect(
        screen.getByText(`${errorMessages.NUMBER_SEGMENT_EMPTY}: Код объекта, Раздел`),
      ).toBeTruthy();
    });
  });
});
