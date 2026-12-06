// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_CUSTOM_FIELD_BINDINGS,
  ui,
  type CatalogStep,
  type CustomFieldDefinition,
  type Registry,
} from '@nodus/contracts';

const REG_ID = '11111111-1111-4111-8111-111111111111';
const COL_USER_ID = '22222222-2222-4222-8222-222222222222';
const COL_TEXT_ID = '33333333-3333-4333-8333-333333333333';
const HOST_REF_ID = '44444444-4444-4444-8444-444444444444';
const EMPTY_RULE = { mode: 'all' as const, roleIds: [], departmentIds: [], userIds: [] };

/** Заготовка определения портального атрибута. */
const makeDef = (
  id: string,
  name: string,
  type: CustomFieldDefinition['type'],
  registryIds: string[],
  settings: CustomFieldDefinition['settings'] = {},
): CustomFieldDefinition => ({
  id,
  number: 1,
  type,
  name,
  hint: null,
  settings,
  dictionary: null,
  defaultValue: null,
  defaultRefs: [],
  reportIndexed: false,
  isCompany: false,
  companyValue: null,
  bindings: { ...EMPTY_CUSTOM_FIELD_BINDINGS, registryIds },
  sortOrder: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});

const mocks = vi.hoisted(() => ({
  registries: [] as Registry[],
  allDefs: [] as CustomFieldDefinition[],
  hostDefs: [] as CustomFieldDefinition[],
}));

vi.mock('../../../../../shared/registries/api/registries-api.js', () => ({
  useRegistries: () => ({ data: mocks.registries }),
}));
vi.mock('../../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: (category?: string) => ({
    data: category ? mocks.hostDefs : mocks.allDefs,
  }),
}));
vi.mock('./step-writes-editor.js', () => ({
  StepWritesEditor: () => <div data-testid="step-writes" />,
}));
vi.mock('../../../../../shared/custom-fields/value-editor.js', () => ({
  CustomFieldEditor: ({
    definition,
    onCommit,
  }: {
    definition: CustomFieldDefinition;
    onCommit: (val: string | null) => void;
  }) => (
    <input aria-label={`значение:${definition.name}`} onChange={(e) => onCommit(e.target.value)} />
  ),
}));
vi.mock('../../../../../shared/custom-fields/formula/type-formula-control.js', () => ({
  TypeFormulaControl: ({ onChange }: { onChange: (f: unknown) => void }) => (
    <button type="button" onClick={() => onChange({ kind: 'literal', value: 'x' })}>
      Формула
    </button>
  ),
}));

import { stepPhrase, type StepPhraseLookups } from '../../../model/step-phrases.js';
import { RegistryStepRows } from './step-registry-rows.js';

beforeAll(() => {
  if (typeof Element !== 'undefined') {
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.scrollIntoView = () => {};
  }
});

const REGISTRY_FIXTURE: Registry = {
  id: REG_ID,
  name: 'Журнал контроля',
  description: null,
  icon: null,
  color: null,
  titleFieldId: null,
  access: { view: EMPTY_RULE, create: EMPTY_RULE, edit: EMPTY_RULE, delete: EMPTY_RULE },
  form: { fields: [] },
  archivedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  viewer: { canView: true, canCreate: true, canEdit: true, canDelete: true, canManage: true },
};

const LOOKUPS: StepPhraseLookups = {
  fieldName: () => null,
  typeName: () => null,
  buttonName: () => null,
  stageName: () => null,
  userName: () => null,
  templateName: () => null,
};

afterEach(() => {
  cleanup();
  mocks.registries = [];
  mocks.allDefs = [];
  mocks.hostDefs = [];
});

describe('RegistryStepRows и RegistryStepFilters (#636)', () => {
  it('для add_registry_row выбирает реестр, saveToField и показывает блок заполнения колонок', () => {
    mocks.registries = [REGISTRY_FIXTURE];
    mocks.hostDefs = [
      makeDef(HOST_REF_ID, 'Строка журнала', 'registry_row', [], { registryId: REG_ID }),
    ];
    const onChange = vi.fn();
    const step: Extract<CatalogStep, { kind: 'add_registry_row' }> = {
      kind: 'add_registry_row',
      id: 's-1',
      condition: null,
      registryId: REG_ID,
      writes: [],
      saveToField: null,
    };

    render(<RegistryStepRows step={step} category="task" readOnly={false} onChange={onChange} />);

    expect(screen.getByTestId('step-writes')).toBeTruthy();
    fireEvent.click(screen.getByRole('combobox', { name: ui.registries.steps.saveToFieldLabel }));
    fireEvent.click(screen.getByRole('option', { name: 'Строка журнала' }));
    expect(onChange).toHaveBeenCalledWith({ ...step, saveToField: `cf.${HOST_REF_ID}` });
  });

  it('для update_registry_row переключает scope на ref_field и выбирает refField', () => {
    mocks.registries = [REGISTRY_FIXTURE];
    mocks.hostDefs = [
      makeDef(HOST_REF_ID, 'Ссылка на строку', 'registry_row', [], { registryId: REG_ID }),
    ];
    const onChange = vi.fn();
    const step: Extract<CatalogStep, { kind: 'update_registry_row' }> = {
      kind: 'update_registry_row',
      id: 's-2',
      condition: null,
      registryId: REG_ID,
      scope: 'self',
      refField: null,
      where: [],
      match: 'latest',
      writes: [],
    };

    const { rerender } = render(
      <RegistryStepRows step={step} category="task" readOnly={false} onChange={onChange} />,
    );
    fireEvent.click(screen.getByRole('combobox', { name: ui.registries.steps.scopeLabel }));
    fireEvent.click(screen.getByRole('option', { name: ui.registries.steps.scopeRefField }));
    expect(onChange).toHaveBeenCalledWith({ ...step, scope: 'ref_field' });

    rerender(
      <RegistryStepRows
        step={{ ...step, scope: 'ref_field' }}
        category="task"
        readOnly={false}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole('combobox', { name: ui.registries.steps.refFieldLabel }));
    fireEvent.click(screen.getByRole('option', { name: 'Ссылка на строку' }));
    expect(onChange).toHaveBeenLastCalledWith({
      ...step,
      scope: 'ref_field',
      refField: `cf.${HOST_REF_ID}`,
    });
  });

  it('добавляет, редактирует (значение, оператор, actor) и удаляет условия where', () => {
    mocks.registries = [REGISTRY_FIXTURE];
    mocks.allDefs = [
      makeDef(COL_USER_ID, 'Ответственный', 'user', [REG_ID]),
      makeDef(COL_TEXT_ID, 'Комментарий', 'text', [REG_ID]),
    ];
    const onChange = vi.fn();
    const baseStep: Extract<CatalogStep, { kind: 'update_registry_row' }> = {
      kind: 'update_registry_row',
      id: 's-3',
      condition: null,
      registryId: REG_ID,
      scope: 'all',
      refField: null,
      where: [],
      match: 'latest',
      writes: [],
    };

    const { rerender } = render(
      <RegistryStepRows step={baseStep} category="task" readOnly={false} onChange={onChange} />,
    );
    fireEvent.click(screen.getByRole('button', { name: ui.registries.steps.addWhere }));
    const addedWhere = [
      {
        field: `cf.${COL_USER_ID}` as const,
        op: 'eq' as const,
        value: { kind: 'value' as const, value: null },
      },
    ];
    expect(onChange).toHaveBeenCalledWith({ ...baseStep, where: addedWhere });

    rerender(
      <RegistryStepRows
        step={{ ...baseStep, where: addedWhere }}
        category="task"
        readOnly={false}
        onChange={onChange}
      />,
    );
    fireEvent.change(screen.getByLabelText('значение:Ответственный'), { target: { value: 'u-1' } });
    expect(onChange).toHaveBeenLastCalledWith({
      ...baseStep,
      where: [{ field: `cf.${COL_USER_ID}`, op: 'eq', value: { kind: 'value', value: 'u-1' } }],
    });

    fireEvent.click(screen.getByRole('combobox', { name: ui.automation.steps.valueModes.value }));
    fireEvent.click(screen.getByRole('option', { name: ui.automation.steps.valueModes.actor }));
    expect(onChange).toHaveBeenLastCalledWith({
      ...baseStep,
      where: [{ field: `cf.${COL_USER_ID}`, op: 'eq', value: { kind: 'actor' } }],
    });

    fireEvent.click(screen.getByRole('button', { name: ui.registries.steps.removeWhere }));
    expect(onChange).toHaveBeenLastCalledWith({ ...baseStep, where: [] });
  });

  it('рендерит delete_registry_row без StepWritesEditor и строит stepPhrase для всех 3 шагов', () => {
    mocks.registries = [REGISTRY_FIXTURE];
    const delStep: Extract<CatalogStep, { kind: 'delete_registry_row' }> = {
      kind: 'delete_registry_row',
      id: 's-4',
      condition: null,
      registryId: REG_ID,
      scope: 'self',
      refField: null,
      where: [],
      match: 'latest',
    };

    render(<RegistryStepRows step={delStep} category="task" readOnly={false} onChange={vi.fn()} />);
    expect(screen.queryByTestId('step-writes')).toBeNull();

    expect(
      stepPhrase(
        { kind: 'add_registry_row', id: '1', condition: null, registryId: REG_ID, writes: [] },
        LOOKUPS,
      ),
    ).toBe(ui.registries.steps.addRow);
    expect(stepPhrase({ ...delStep, kind: 'update_registry_row', writes: [] }, LOOKUPS)).toBe(
      ui.registries.steps.updateRow,
    );
    expect(stepPhrase(delStep, LOOKUPS)).toBe(ui.registries.steps.deleteRow);
  });
});
