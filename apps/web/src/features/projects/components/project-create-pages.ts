import { useMemo } from 'react';
import type { CustomFieldValues, ProjectTypeForm } from '@nodus/contracts';
import {
  formSlots,
  isProjectCompositionElement,
  missingProjectFields,
  splitFormPages,
  ui,
} from '@nodus/contracts';

/** Вычисляет страницы, обязательные поля текущей страницы и наличие «Состава проекта» (#468). */
export function useProjectCreatePages(
  form: ProjectTypeForm,
  pageIndex: number,
  values: CustomFieldValues,
) {
  const pages = useMemo(
    () => splitFormPages(form.fields, ui.projectScheme.forms.defaultFirstPage),
    [form.fields],
  );
  const safePageIndex = Math.min(pageIndex, Math.max(0, pages.length - 1));
  const currentPage = pages[safePageIndex] ?? {
    id: 'page-0',
    title: ui.projectScheme.forms.defaultFirstPage,
    elements: form.fields,
  };
  const isMultiPage = pages.length > 1;
  const isLastPage = safePageIndex >= pages.length - 1;
  const hasComposition = form.fields.some(isProjectCompositionElement);
  const missing = missingProjectFields(form, { customFields: values });
  const currentPageMissing = useMemo(() => {
    const pageFieldIds = new Set(
      formSlots({ fields: currentPage.elements }).map((slot) => slot.fieldId),
    );
    return missing.filter((id) => pageFieldIds.has(id));
  }, [currentPage.elements, missing]);
  const pageHasComposition = currentPage.elements.some(isProjectCompositionElement);
  return {
    pages,
    safePageIndex,
    currentPage,
    isMultiPage,
    isLastPage,
    hasComposition,
    missing,
    currentPageMissing,
    pageHasComposition,
  };
}
