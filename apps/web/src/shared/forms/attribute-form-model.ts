import type {
  FieldFormElement,
  FieldFormSlot,
  FieldFormState,
  FolderNodeDisplay,
  FormulaNode,
  ProjectFolderNodeElement,
  ProjectFolderTreePreviewElement,
  ProjectStarterWorksElement,
  ProjectSystemElement,
  ProjectSystemKey,
} from '@nodus/contracts';
import {
  isFieldFormSlot,
  isFormDecor,
  isProjectFolderNodeElement,
  isProjectFolderTreePreviewElement,
  isProjectStarterWorksElement,
  isProjectSystemElement,
} from '@nodus/contracts';

import {
  newDecorId,
  type BuilderField,
  type BuilderItem,
  type BuilderValue,
} from './builder/builder-model.js';

/**
 * Форма атрибутов места (вид папки, тип проекта, строка реестра) ↔ редактор
 * окна (#496, единое ядро; #468): слот атрибута, системная строка и узел
 * дерева папок — обычные поля редактора с подписью, подсказкой, шириной и
 * высотой; оформление и блоки структуры (`folder_tree_preview`, `starter_works`)
 * — общие элементы списка.
 */

export const ATTRIBUTE_FIELD_PREFIX = 'field:';
export const ATTRIBUTE_SYSTEM_PREFIX = 'system:';
export const ATTRIBUTE_FOLDER_NODE_PREFIX = 'folder_node:';

export interface AttributeExtra {
  state?: FieldFormState;
  formula?: FormulaNode;
  /** Вид отображения узла `list_values` дерева папок в форме создания проекта (#468). */
  display?: FolderNodeDisplay;
  /** Исходный валидный id блока структуры (`formDecorIdSchema`). */
  decorId?: string;
}

export type AttributeElement =
  | FieldFormElement
  | ProjectSystemElement
  | ProjectFolderNodeElement
  | ProjectFolderTreePreviewElement
  | ProjectStarterWorksElement;

export function attributeFieldKey(fieldId: string): string {
  return `${ATTRIBUTE_FIELD_PREFIX}${fieldId}`;
}

export function attributeSystemKey(key: ProjectSystemKey): string {
  return `${ATTRIBUTE_SYSTEM_PREFIX}${key}`;
}

/** Ключ поля узла дерева папок в модели редактора формы. */
export function attributeFolderNodeKey(treeNodeId: string): string {
  return `${ATTRIBUTE_FOLDER_NODE_PREFIX}${treeNodeId}`;
}

export function fieldIdOfAttributeKey(key: string): string | null {
  return key.startsWith(ATTRIBUTE_FIELD_PREFIX) ? key.slice(ATTRIBUTE_FIELD_PREFIX.length) : null;
}

export function systemKeyOfAttributeKey(key: string): string | null {
  return key.startsWith(ATTRIBUTE_SYSTEM_PREFIX) ? key.slice(ATTRIBUTE_SYSTEM_PREFIX.length) : null;
}

/** Извлекает идентификатор узла дерева папок из ключа редактора формы (`null`, если не узел дерева). */
export function treeNodeIdOfAttributeKey(key: string): string | null {
  return key.startsWith(ATTRIBUTE_FOLDER_NODE_PREFIX)
    ? key.slice(ATTRIBUTE_FOLDER_NODE_PREFIX.length)
    : null;
}

export function attributeToBuilder(
  elements: readonly AttributeElement[],
): BuilderValue<AttributeExtra> {
  const items: BuilderItem<AttributeExtra>[] = elements.map((element) => {
    if (isFormDecor(element)) return element;
    if (isProjectFolderTreePreviewElement(element)) {
      return {
        kind: 'block',
        block: 'folder_tree_preview',
        label: element.label ?? null,
        hint: element.hint ?? null,
        extra: { decorId: element.id },
      };
    }
    if (isProjectStarterWorksElement(element)) {
      return {
        kind: 'block',
        block: 'starter_works',
        label: element.label ?? null,
        hint: element.hint ?? null,
        extra: { decorId: element.id },
      };
    }
    if (isProjectFolderNodeElement(element)) {
      return {
        kind: 'field',
        key: attributeFolderNodeKey(element.treeNodeId),
        label: element.label ?? null,
        hint: element.hint ?? null,
        width: element.width ?? 'full',
        extra: element.display ? { display: element.display } : {},
      };
    }
    if (isProjectSystemElement(element)) {
      return {
        kind: 'field',
        key: attributeSystemKey(element.key),
        label: element.label ?? null,
        hint: null,
        width: element.width ?? 'full',
        ...(element.height ? { height: element.height } : {}),
        extra: {},
      };
    }
    return {
      kind: 'field',
      key: attributeFieldKey(element.fieldId),
      label: element.label ?? null,
      hint: element.hint ?? null,
      width: element.width ?? 'full',
      ...(element.height ? { height: element.height } : {}),
      extra: {
        state: element.state,
        ...(element.formula ? { formula: element.formula } : {}),
      },
    };
  });
  return { items, locks: [] };
}

const trimmed = (value: string | null | undefined): string | null => value?.trim() || null;

function slotOf(field: BuilderField<AttributeExtra>): FieldFormSlot {
  const fieldId = fieldIdOfAttributeKey(field.key);
  if (fieldId === null) throw new Error(`not an attribute key: ${field.key}`);
  const label = trimmed(field.label);
  const hint = trimmed(field.hint);
  return {
    fieldId,
    state: field.extra.state ?? 'optional',
    ...(field.extra.formula ? { formula: field.extra.formula } : {}),
    label,
    ...(hint ? { hint } : {}),
    ...(field.width === 'half' ? { width: 'half' as const } : {}),
    ...(field.height ? { height: field.height } : {}),
  };
}

function systemOf(field: BuilderField<AttributeExtra>): ProjectSystemElement {
  const key = systemKeyOfAttributeKey(field.key);
  if (key === null) throw new Error(`not a system key: ${field.key}`);
  const label = trimmed(field.label);
  return {
    kind: 'system',
    key: key as ProjectSystemKey,
    ...(label ? { label } : {}),
    ...(field.width === 'half' ? { width: 'half' as const } : {}),
    ...(field.height ? { height: field.height } : {}),
  };
}

function folderNodeOf(field: BuilderField<AttributeExtra>): ProjectFolderNodeElement {
  const treeNodeId = treeNodeIdOfAttributeKey(field.key);
  if (treeNodeId === null) throw new Error(`not a folder node key: ${field.key}`);
  const label = trimmed(field.label);
  const hint = trimmed(field.hint);
  return {
    kind: 'folder_node',
    treeNodeId,
    ...(label ? { label } : {}),
    ...(hint ? { hint } : {}),
    ...(field.width === 'half' ? { width: 'half' as const } : {}),
    ...(field.extra.display ? { display: field.extra.display } : {}),
  };
}

export function attributeFromBuilder(value: BuilderValue<AttributeExtra>): AttributeElement[] {
  return value.items.flatMap((item): AttributeElement[] => {
    if (isFormDecor(item)) return [item];
    if (item.kind === 'block' && item.block === 'folder_tree_preview') {
      const label = trimmed(item.label);
      const hint = trimmed(item.hint);
      return [
        {
          kind: 'folder_tree_preview',
          id: item.extra.decorId ?? newDecorId(),
          ...(label ? { label } : {}),
          ...(hint ? { hint } : {}),
        },
      ];
    }
    if (item.kind === 'block' && item.block === 'starter_works') {
      const label = trimmed(item.label);
      const hint = trimmed(item.hint);
      return [
        {
          kind: 'starter_works',
          id: item.extra.decorId ?? newDecorId(),
          ...(label ? { label } : {}),
          ...(hint ? { hint } : {}),
        },
      ];
    }
    if (item.kind !== 'field') return [];
    if (treeNodeIdOfAttributeKey(item.key) !== null) return [folderNodeOf(item)];
    if (systemKeyOfAttributeKey(item.key) !== null) return [systemOf(item)];
    if (fieldIdOfAttributeKey(item.key) !== null) return [slotOf(item)];
    return [];
  });
}

export function isSlotElement(element: AttributeElement): element is FieldFormSlot {
  return isFieldFormSlot(element);
}
