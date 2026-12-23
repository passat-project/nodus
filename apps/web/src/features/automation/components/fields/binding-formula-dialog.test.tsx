// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_CUSTOM_FIELD_BINDINGS, type CustomFieldDefinition } from '@nodus/contracts';

const captured = vi.hoisted(() => ({
  ownDefinitions: [] as readonly CustomFieldDefinition[],
  allDefinitions: [] as CustomFieldDefinition[],
}));

vi.mock('../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: captured.allDefinitions }),
}));

vi.mock('../../../../shared/custom-fields/formula/type-formula-dialog.js', () => ({
  TypeFormulaDialog: ({ ownDefinitions }: { ownDefinitions: readonly CustomFieldDefinition[] }) => {
    captured.ownDefinitions = ownDefinitions;
    return null;
  },
}));

import { BindingFormulaDialog } from './binding-formula-dialog.js';

const REG_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_REG_ID = '22222222-2222-4222-8222-222222222222';

function makeDef(
  id: string,
  number: number,
  registryIds: string[],
  nodeKindIds: string[] = [],
): CustomFieldDefinition {
  return {
    id,
    number,
    type: 'number',
    name: `Поле ${number}`,
    hint: null,
    settings: {},
    dictionary: null,
    defaultValue: null,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: false,
    companyValue: null,
    bindings: { ...EMPTY_CUSTOM_FIELD_BINDINGS, registryIds, nodeKindIds },
    sortOrder: number,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

afterEach(() => {
  cleanup();
  captured.ownDefinitions = [];
  captured.allDefinitions = [];
});

describe('BindingFormulaDialog: реестры и исключение целевого поля', () => {
  it('для hostKind=registry_row фильтрует поля по registryIds и исключает definition.id', () => {
    const target = makeDef('f-self', 1, [REG_ID]);
    const sibling = makeDef('f-sibling', 2, [REG_ID]);
    const foreignReg = makeDef('f-other', 3, [OTHER_REG_ID]);
    const folderField = makeDef('f-node', 4, [], [REG_ID]);
    captured.allDefinitions = [target, sibling, foreignReg, folderField];

    render(
      <BindingFormulaDialog
        targetId={REG_ID}
        hostKind="registry_row"
        definition={target}
        initial={null}
        onSave={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(captured.ownDefinitions.map((entry) => entry.id)).toEqual(['f-sibling']);
  });
});
