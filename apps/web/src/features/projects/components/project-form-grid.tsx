import type { ReactNode } from 'react';
import type {
  CustomFieldDefinition,
  CustomFieldRef,
  CustomFieldValue,
  CustomFieldValues,
  ProjectType,
  ProjectTypeFormElement,
  ProjectSystemKey,
} from '@nodus/contracts';
import {
  effectiveProjectTypeForm,
  formFieldWidth,
  isCustomFieldValueFilled,
  isFormDecor,
  isProjectCompositionElement,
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
 * строки, элемент «Состав проекта» и оформление — в порядке редактора окна.
 * Подпись, подсказка, ширина и высота — из формы типа; «скрытые» слоты не
 * показываются. Поддерживает срез элементов одной страницы (`elements`).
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
  renderComposition,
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
  /** Контрол элемента «Состав проекта» (#468); если не передан — элемент пропускается. */
  renderComposition?: () => ReactNode;
}) {
  if (!type) return null;
  const sourceElements = elements ?? effectiveProjectTypeForm(type, definitions).fields;
  const byId = new Map(definitions.map((definition) => [definition.id, definition]));
  const items = sourceElements.flatMap((element): FormGridItem[] => {
    if (isFormDecor(element)) {
      if (element.kind === 'page_break') return [];
      return [{ id: element.id, width: 'full', node: <FormDecorView decor={element} /> }];
    }
    if (isProjectSystemElement(element)) {
      const control = renderSystem(element.key);
      if (control === null) return [];
      return [
        {
          id: `system:${element.key}`,
          width: element.width ?? 'full',
          node: (
            <FormFieldShell
              label={element.label ?? systemLabel?.(element.key) ?? element.key}
              height={element.key === 'description' ? (element.height ?? 'lines') : undefined}
            >
              {control}
            </FormFieldShell>
          ),
        },
      ];
    }
    if (isProjectCompositionElement(element)) {
      const control = renderComposition?.();
      if (!control) return [];
      return [
        {
          id: element.id,
          width: 'full',
          node: (
            <FormFieldShell label={element.label ?? ui.projectScheme.forms.compositionElement}>
              {control}
            </FormFieldShell>
          ),
        },
      ];
    }
    const definition = byId.get(element.fieldId);
    if (!definition || element.state === 'hidden') return [];
    const required = element.state === 'required';
    const missing = required && !isCustomFieldValueFilled(values[definition.id]);
    return [
      {
        id: definition.id,
        width: formFieldWidth(element),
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
              onCommit={(value, picked) => onChange(definition.id, value, picked)}
            />
            {missing && errors?.has(definition.id) ? (
              <span className="text-xs text-danger">{ui.structure.requiredEmpty}</span>
            ) : null}
          </FormFieldShell>
        ),
      },
    ];
  });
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
