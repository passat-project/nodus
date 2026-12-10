import type { ReactNode } from 'react';
import type {
  CustomFieldDefinition,
  CustomFieldRef,
  CustomFieldValue,
  CustomFieldValues,
  ProjectFolderNodeElement,
  ProjectFolderTreePreviewElement,
  ProjectStarterWorksElement,
  ProjectSystemKey,
  ProjectType,
  ProjectTypeFormElement,
} from '@nodus/contracts';
import {
  effectiveProjectTypeForm,
  formFieldWidth,
  isCustomFieldValueFilled,
  isFormDecor,
  isProjectFolderNodeElement,
  isProjectFolderTreePreviewElement,
  isProjectStarterWorksElement,
  isProjectSystemElement,
  ui,
} from '@nodus/contracts';

import { CustomFieldEditor } from '../../../shared/custom-fields/value-editor.js';
import {
  FormDecorView,
  FormFieldShell,
  FormGrid,
  type FormGridItem,
} from '../../../shared/forms/form-grid.js';

/**
 * Окно проекта на общей сетке (#496, Р2; #468): атрибуты формы типа, системные
 * строки, отдельные узлы дерева папок (`folder_node`), блок дерева структуры
 * (`folder_tree_preview`), стартовые работы (`starter_works`) и оформление —
 * ровно в порядке и ширине конструктора формы.
 */
export function ProjectFormGrid({
  type,
  elements,
  definitions,
  values,
  refs,
  errors,
  onChange,
  systemLabel,
  renderSystem,
  renderFolderNode,
  renderTreePreview,
  renderStarterWorks,
}: {
  type: ProjectType | null;
  /** Явный список элементов (например, одна страница многостраничной формы). */
  elements?: readonly ProjectTypeFormElement[];
  definitions: readonly CustomFieldDefinition[];
  values: CustomFieldValues;
  refs: readonly CustomFieldRef[];
  errors?: ReadonlySet<string>;
  onChange: (fieldId: string, value: CustomFieldValue | null, picked?: CustomFieldRef[]) => void;
  systemLabel?: (key: ProjectSystemKey) => string;
  /** Контрол системной строки; null — не показывать. */
  renderSystem: (key: ProjectSystemKey) => ReactNode | null;
  /** Контрол отдельного узла дерева папок (`folder_node`); null — не показывать. */
  renderFolderNode?: (element: ProjectFolderNodeElement) => ReactNode | null;
  /** Контрол блока «Дерево структуры» (`folder_tree_preview`). */
  renderTreePreview?: (element: ProjectFolderTreePreviewElement) => ReactNode | null;
  /** Контрол блока «Стартовые работы» (`starter_works`). */
  renderStarterWorks?: (element: ProjectStarterWorksElement) => ReactNode | null;
}) {
  if (!type) return null;
  const sourceElements = elements ?? effectiveProjectTypeForm(type, definitions).fields;
  const byId = new Map(definitions.map((definition) => [definition.id, definition]));
  /**
   * Элемент сетки с метаданными оформления: позволяет отсечь висячие `heading`/`gap`,
   * а также `note`, если после заметки в исходной форме были пропущены поля (как элементы структуры в `ProjectEditDialog`).
   */
  type RawGridItem = FormGridItem & {
    decorKind?: 'heading' | 'note' | 'gap';
    sourceIndex: number;
  };
  let lastSkippedNonDecorIndex = -1;
  const rawItems: RawGridItem[] = [];
  for (let sourceIndex = 0; sourceIndex < sourceElements.length; sourceIndex += 1) {
    const element = sourceElements[sourceIndex]!;
    if (isFormDecor(element)) {
      if (element.kind === 'page_break') continue;
      rawItems.push({
        id: element.id,
        width: 'full',
        decorKind: element.kind,
        sourceIndex,
        node: <FormDecorView decor={element} />,
      });
      continue;
    }
    if (isProjectSystemElement(element)) {
      const control = renderSystem(element.key);
      if (control === null) {
        lastSkippedNonDecorIndex = sourceIndex;
        continue;
      }
      rawItems.push({
        id: `system:${element.key}`,
        width: element.width ?? 'full',
        sourceIndex,
        node: (
          <FormFieldShell
            label={element.label ?? systemLabel?.(element.key) ?? element.key}
            height={element.key === 'description' ? (element.height ?? 'lines') : undefined}
          >
            {control}
          </FormFieldShell>
        ),
      });
      continue;
    }
    if (isProjectFolderNodeElement(element)) {
      const control = renderFolderNode?.(element);
      if (!control) {
        lastSkippedNonDecorIndex = sourceIndex;
        continue;
      }
      rawItems.push({
        id: `folder_node:${element.treeNodeId}`,
        width: element.width ?? 'full',
        sourceIndex,
        node: control,
      });
      continue;
    }
    if (isProjectFolderTreePreviewElement(element)) {
      const control = renderTreePreview?.(element);
      if (!control) {
        lastSkippedNonDecorIndex = sourceIndex;
        continue;
      }
      rawItems.push({
        id: element.id,
        width: 'full',
        sourceIndex,
        node:
          element.label || element.hint ? (
            <FormFieldShell label={element.label ?? ''} hint={element.hint}>
              {control}
            </FormFieldShell>
          ) : (
            control
          ),
      });
      continue;
    }
    if (isProjectStarterWorksElement(element)) {
      const control = renderStarterWorks?.(element);
      if (!control) {
        lastSkippedNonDecorIndex = sourceIndex;
        continue;
      }
      rawItems.push({
        id: element.id,
        width: 'full',
        sourceIndex,
        node:
          element.label || element.hint ? (
            <FormFieldShell label={element.label ?? ''} hint={element.hint}>
              {control}
            </FormFieldShell>
          ) : (
            control
          ),
      });
      continue;
    }
    const definition = byId.get(element.fieldId);
    if (!definition || element.state === 'hidden') {
      lastSkippedNonDecorIndex = sourceIndex;
      continue;
    }
    const required = element.state === 'required';
    const missing = required && !isCustomFieldValueFilled(values[definition.id]);
    rawItems.push({
      id: definition.id,
      width: formFieldWidth(element),
      sourceIndex,
      node: (
        <FormFieldShell
          label={element.label ?? definition.name}
          required={required}
          hint={element.hint ?? definition.hint}
          height={definition.type === 'long_text' ? (element.height ?? 'lines') : undefined}
        >
          <CustomFieldEditor
            definition={definition}
            value={values[definition.id]}
            refs={refs}
            variant="form"
            commitOnChange
            onCommit={(value, picked) => onChange(definition.id, value, picked)}
          />
          {missing && errors?.has(definition.id) ? (
            <span className="text-xs text-danger">{ui.structure.requiredEmpty}</span>
          ) : null}
        </FormFieldShell>
      ),
    });
  }
  // В хвосте отсекаем структурный декор (`heading`/`gap`), а пояснение (`note`) — только если после него
  // в исходной форме остались пропущенные поля (например, элементы структуры в `ProjectEditDialog`).
  let keepUntil = rawItems.length - 1;
  while (keepUntil >= 0) {
    const item = rawItems[keepUntil]!;
    if (!item.decorKind) break;
    if (item.decorKind === 'note' && lastSkippedNonDecorIndex <= item.sourceIndex) break;
    keepUntil -= 1;
  }
  const items: FormGridItem[] = keepUntil >= 0 ? rawItems.slice(0, keepUntil + 1) : [];
  return items.length === 0 ? null : <FormGrid items={items} />;
}

export const PROJECT_SYSTEM_LABELS: Readonly<Record<ProjectSystemKey, string>> = {
  manager: ui.projects.manager,
  assistants: ui.projects.assistants,
  observers: ui.projects.observers,
  portfolio: ui.projects.filterPortfolio,
  visibility: ui.projects.fieldVisibility,
  endDate: ui.projects.deadline,
  description: ui.projects.fieldDescription,
};
