// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CustomFieldDefinition, FolderTreeNode, NodeKind } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

const { defsState, dictState } = vi.hoisted(() => ({
  defsState: { items: [] as CustomFieldDefinition[] },
  dictState: { items: [] as { id: string; name: string; isActive: boolean }[] },
}));

vi.mock('../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: defsState.items }),
}));
vi.mock('../../../../shared/dictionaries/queries.js', () => ({
  useDictionaryItems: () => ({ data: dictState.items }),
}));
vi.mock('../../../../shared/custom-fields/value-editor.js', () => ({
  CustomFieldEditor: ({
    definition,
    value,
    disabled,
    onCommit,
  }: {
    definition: CustomFieldDefinition;
    value: unknown;
    disabled: boolean;
    onCommit: (val: unknown) => void;
  }) => (
    <div data-testid={`cf-editor-${definition.id}`} data-disabled={String(disabled)}>
      <span>{String(value ?? '')}</span>
      <button type="button" onClick={() => onCommit('Новое значение')}>
        commit-{definition.id}
      </button>
      <button type="button" onClick={() => onCommit('')}>
        clear-{definition.id}
      </button>
    </div>
  ),
}));
// Лёгкий Select без порталов Radix для точного тестирования onValueChange в jsdom.
vi.mock('@nodus/ui/components/select', () => ({
  Select: ({
    value,
    disabled,
    onValueChange,
    children,
  }: {
    value: string;
    disabled?: boolean;
    onValueChange: (val: string) => void;
    children: ReactNode;
  }) => (
    <select
      aria-label={value || 'select'}
      value={value}
      disabled={disabled}
      onChange={(e) => onValueChange(e.target.value)}
    >
      <option value="" disabled>
        —
      </option>
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}));

import { FolderTreeNodeInspector } from './folder-tree-node-inspector.js';
import { FolderTreePresetFieldsEditor } from './folder-tree-preset-editor.js';

const t = ui.projectScheme.tree;
const K1 = '00000000-0000-4000-8000-000000000001';
const CF_LIST_1 = '11111111-1111-4111-8111-111111111111';
const CF_LIST_2 = '11111111-1111-4111-8111-111111111112';
const CF_TEXT = '22222222-2222-4222-8222-222222222222';
const CF_COUNTER = '33333333-3333-4333-8333-333333333333';
const KIND_1 = {
  id: K1,
  name: 'Комплект',
  icon: 'folder',
  color: 'blue',
  archivedAt: null,
} as unknown as NodeKind;

/** Фабрика определения атрибута папки. */
function makeDef(
  id: string,
  type: CustomFieldDefinition['type'],
  name: string,
  boundKinds: string[] = [K1],
  dictCode?: string,
): CustomFieldDefinition {
  return {
    id,
    number: 1,
    type,
    name,
    hint: null,
    settings: {},
    dictionary: dictCode ? { id: 'd1', code: dictCode, name: 'Справ', isSystem: false } : null,
    defaultValue: null,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: false,
    companyValue: null,
    bindings: {
      processTypeIds: [],
      projectTypeIds: [],
      nodeKindIds: boundKinds,
      registryIds: [],
      resourceTypeIds: [],
      employeeCard: false,
    },
    sortOrder: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

/** Фабрика узла дерева папок. */
function makeNode(overrides: Partial<FolderTreeNode> = {}): FolderTreeNode {
  return {
    id: 'n1',
    parentId: null,
    kindId: K1,
    name: 'Комплект',
    mode: 'checkbox',
    presetFields: {},
    sortOrder: 0,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  defsState.items = [];
  dictState.items = [];
});

describe('FolderTreeNodeInspector и FolderTreePresetFieldsEditor (#468)', () => {
  it('меняет название, режим с автоподстановкой listFieldId, закрытие и удаление', () => {
    defsState.items = [
      makeDef(CF_LIST_1, 'enum', 'Марка', [K1], 'marks'),
      makeDef(CF_LIST_2, 'multienum', 'Разделы', ['other-kind'], 'sections'),
    ];
    const onPatch = vi.fn();
    const onRemove = vi.fn();
    const onClose = vi.fn();
    render(
      <FolderTreeNodeInspector
        node={makeNode()}
        kind={KIND_1}
        readOnly={false}
        onPatch={onPatch}
        onRemove={onRemove}
        onClose={onClose}
      />,
    );

    fireEvent.change(screen.getByPlaceholderText(t.nodeNamePlaceholder), {
      target: { value: 'Том АР' },
    });
    expect(onPatch).toHaveBeenCalledWith({ name: 'Том АР' });

    fireEvent.change(screen.getByLabelText('checkbox'), { target: { value: 'list_values' } });
    expect(onPatch).toHaveBeenCalledWith({ mode: 'list_values', listFieldId: CF_LIST_1 });

    fireEvent.click(screen.getByRole('button', { name: ui.common.close }));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: t.removeNode }));
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it('в режиме list_values управляет allowedOptionIds, defaultOptionIds и сбрасывает при смене поля', () => {
    defsState.items = [
      makeDef(CF_LIST_1, 'enum', 'Марка', [], 'marks'),
      makeDef(CF_LIST_2, 'multienum', 'Стадии', [], 'stages'),
    ];
    dictState.items = [
      { id: 'o1', name: 'АР', isActive: true },
      { id: 'o2', name: 'КЖ', isActive: true },
      { id: 'o3', name: 'Архивная', isActive: false },
    ];
    const onPatch = vi.fn();
    const base = makeNode({
      mode: 'list_values',
      listFieldId: CF_LIST_1,
      defaultOptionIds: ['o1'],
    });

    const { rerender } = render(
      <FolderTreeNodeInspector
        node={base}
        kind={null}
        readOnly
        onPatch={onPatch}
        onRemove={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: t.removeNode })).toBeNull();
    expect(screen.queryByText('Архивная')).toBeNull();

    rerender(
      <FolderTreeNodeInspector
        node={base}
        kind={KIND_1}
        readOnly={false}
        onPatch={onPatch}
        onRemove={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getAllByRole('checkbox')[0]!);
    expect(onPatch).toHaveBeenCalledWith({ allowedOptionIds: ['o2'], defaultOptionIds: undefined });

    // Возврат последней исключённой опции сбрасывает allowedOptionIds в undefined
    rerender(
      <FolderTreeNodeInspector
        node={makeNode({ mode: 'list_values', listFieldId: CF_LIST_1, allowedOptionIds: ['o2'] })}
        kind={KIND_1}
        readOnly={false}
        onPatch={onPatch}
        onRemove={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getAllByRole('checkbox')[0]!);
    expect(onPatch).toHaveBeenCalledWith({
      allowedOptionIds: undefined,
      defaultOptionIds: undefined,
    });

    // Переключение defaultOptionIds (добавление и снятие последнего)
    rerender(
      <FolderTreeNodeInspector
        node={makeNode({ mode: 'list_values', listFieldId: CF_LIST_1, defaultOptionIds: ['o2'] })}
        kind={KIND_1}
        readOnly={false}
        onPatch={onPatch}
        onRemove={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const allChecks = screen.getAllByRole('checkbox');
    fireEvent.click(allChecks[1]!);
    expect(onPatch).toHaveBeenCalledWith({ defaultOptionIds: ['o2', 'o1'] });
    fireEvent.click(allChecks[3]!);
    expect(onPatch).toHaveBeenCalledWith({ defaultOptionIds: undefined });

    // Смена listFieldId сбрасывает ограничения
    fireEvent.change(screen.getByLabelText(CF_LIST_1), { target: { value: CF_LIST_2 } });
    expect(onPatch).toHaveBeenCalledWith({
      listFieldId: CF_LIST_2,
      allowedOptionIds: undefined,
      defaultOptionIds: undefined,
    });
  });

  it('FolderTreePresetFieldsEditor добавляет черновик поля, коммитит/очищает и сбрасывается при смене узла', () => {
    const kindFields = [
      makeDef(CF_TEXT, 'text', 'Примечание'),
      makeDef(CF_COUNTER, 'counter', 'Автономер'),
    ];
    const onPatch = vi.fn();
    const { rerender } = render(
      <FolderTreePresetFieldsEditor
        node={makeNode({ id: 'n1', presetFields: {} })}
        kindFields={kindFields}
        readOnly={false}
        onPatch={onPatch}
      />,
    );

    expect(screen.getByText(t.presetFieldsEmpty)).toBeTruthy();
    expect(screen.queryByText('Автономер')).toBeNull();

    fireEvent.change(screen.getByLabelText('select'), { target: { value: CF_TEXT } });
    expect(screen.getByTestId(`cf-editor-${CF_TEXT}`)).toBeTruthy();
    fireEvent.click(screen.getByText(`commit-${CF_TEXT}`));
    expect(onPatch).toHaveBeenCalledWith({ presetFields: { [CF_TEXT]: 'Новое значение' } });

    rerender(
      <FolderTreePresetFieldsEditor
        node={makeNode({ id: 'n1', presetFields: { [CF_TEXT]: 'Старое' } })}
        kindFields={kindFields}
        readOnly={false}
        onPatch={onPatch}
      />,
    );
    fireEvent.click(screen.getByText(`clear-${CF_TEXT}`));
    expect(onPatch).toHaveBeenCalledWith({ presetFields: {} });
    fireEvent.click(screen.getByRole('button', { name: t.removeNode }));
    expect(onPatch).toHaveBeenCalledWith({ presetFields: {} });

    // Смена node.id сбрасывает локальный черновик; readOnly скрывает select
    rerender(
      <FolderTreePresetFieldsEditor
        node={makeNode({ id: 'n1', presetFields: {} })}
        kindFields={kindFields}
        readOnly={false}
        onPatch={onPatch}
      />,
    );
    fireEvent.change(screen.getByLabelText('select'), { target: { value: CF_TEXT } });
    expect(screen.getByTestId(`cf-editor-${CF_TEXT}`)).toBeTruthy();
    rerender(
      <FolderTreePresetFieldsEditor
        node={makeNode({ id: 'n2', presetFields: {} })}
        kindFields={kindFields}
        readOnly
        onPatch={onPatch}
      />,
    );
    expect(screen.queryByTestId(`cf-editor-${CF_TEXT}`)).toBeNull();
    expect(screen.queryByLabelText('select')).toBeNull();
  });
});
