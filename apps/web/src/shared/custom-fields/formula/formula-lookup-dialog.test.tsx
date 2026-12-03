// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_CUSTOM_FIELD_BINDINGS,
  ui,
  type CustomFieldDefinition,
  type FormulaRegistryLookup,
  type Registry,
} from '@nodus/contracts';

const REG_ID = '11111111-1111-4111-8111-111111111111';
const EMPTY_RULE = { mode: 'all' as const, roleIds: [], departmentIds: [], userIds: [] };

const mocks = vi.hoisted(() => ({
  registries: [] as Registry[],
}));

vi.mock('../../registries/api/registries-api.js', () => ({
  useRegistries: () => ({ data: mocks.registries }),
}));

import { FormulaLookupDialog } from './formula-lookup-dialog.js';

beforeAll(() => {
  if (typeof Element !== 'undefined') {
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.scrollIntoView = () => {};
  }
});

/** Заготовка определения портального атрибута для формулы ВПР. */
function makeDef(
  id: string,
  number: number,
  name: string,
  registryIds: string[] = [],
): CustomFieldDefinition {
  return {
    id,
    number,
    type: 'number',
    name,
    hint: null,
    settings: {},
    dictionary: null,
    defaultValue: null,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: false,
    companyValue: null,
    bindings: { ...EMPTY_CUSTOM_FIELD_BINDINGS, registryIds },
    sortOrder: number,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

const REGISTRY_FIXTURE: Registry = {
  id: REG_ID,
  name: 'Справочник коэффициентов',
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

const OWN_DEFS = [makeDef('22222222-2222-4222-8222-222222222222', 10, 'Сумма')];
const ALL_DEFS = [
  makeDef('33333333-3333-4333-8333-333333333333', 21, 'Нижняя граница', [REG_ID]),
  makeDef('44444444-4444-4444-8444-444444444444', 22, 'Верхняя граница', [REG_ID]),
  makeDef('55555555-5555-4555-8555-555555555555', 23, 'Ставка', [REG_ID]),
];

afterEach(() => {
  cleanup();
  mocks.registries = [];
});

describe('FormulaLookupDialog (#636)', () => {
  it('собирает настройку интервального ВПР по реестру и передаёт её в onApply', () => {
    mocks.registries = [REGISTRY_FIXTURE];
    const onApply = vi.fn();
    const onClose = vi.fn();
    const t = ui.registries.formula;
    const st = ui.registries.steps;

    render(
      <FormulaLookupDialog
        open
        initial={null}
        ownDefinitions={OWN_DEFS}
        allDefinitions={ALL_DEFS}
        onClose={onClose}
        onApply={onApply}
      />,
    );

    const saveButton = screen.getByRole('button', { name: ui.common.save }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(true);

    fireEvent.click(screen.getByRole('combobox', { name: st.pickRegistry }));
    fireEvent.click(screen.getByRole('option', { name: 'Справочник коэффициентов' }));

    fireEvent.click(screen.getByRole('combobox', { name: t.lookupModeLabel }));
    fireEvent.click(screen.getByRole('option', { name: t.lookupModeInterval }));

    fireEvent.click(screen.getByRole('combobox', { name: t.lookupScope }));
    fireEvent.click(screen.getByRole('option', { name: st.scopeProject }));

    fireEvent.click(screen.getByRole('combobox', { name: t.lookupMatchColumn }));
    fireEvent.click(screen.getByRole('option', { name: 'Нижняя граница' }));

    fireEvent.click(screen.getByRole('combobox', { name: t.lookupUpperColumn }));
    fireEvent.click(screen.getByRole('option', { name: 'Верхняя граница' }));

    fireEvent.click(screen.getByRole('combobox', { name: t.lookupReturnColumn }));
    fireEvent.click(screen.getByRole('option', { name: 'Ставка' }));

    expect(saveButton.disabled).toBe(false);
    fireEvent.click(saveButton);

    expect(onApply).toHaveBeenCalledWith({
      kind: 'registry_lookup',
      registryId: REG_ID,
      mode: 'interval',
      lookup: { kind: 'field', source: { kind: 'self' }, number: 10, name: 'Сумма' },
      matchAttr: 21,
      upperAttr: 22,
      returnAttr: 23,
      scope: 'project',
    });
  });

  it('предзаполняет существующую формулу ВПР в режиме exact и закрывается по отмене', () => {
    mocks.registries = [REGISTRY_FIXTURE];
    const onApply = vi.fn();
    const onClose = vi.fn();
    const initial: FormulaRegistryLookup = {
      kind: 'registry_lookup',
      registryId: REG_ID,
      mode: 'exact',
      lookup: { kind: 'field', source: { kind: 'self' }, number: 10, name: 'Сумма' },
      matchAttr: 21,
      returnAttr: 23,
      scope: 'folder',
    };

    render(
      <FormulaLookupDialog
        open
        initial={initial}
        ownDefinitions={OWN_DEFS}
        allDefinitions={ALL_DEFS}
        onClose={onClose}
        onApply={onApply}
      />,
    );

    expect(
      screen.queryByRole('combobox', { name: ui.registries.formula.lookupUpperColumn }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: ui.common.save }));
    expect(onApply).toHaveBeenCalledWith(initial);

    fireEvent.click(screen.getByRole('button', { name: ui.common.cancel }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
