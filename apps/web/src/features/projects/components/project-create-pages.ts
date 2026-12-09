import { useMemo } from 'react';
import type { CustomFieldValues, ProjectTypeForm } from '@nodus/contracts';
import {
  formSlots,
  isProjectFolderNodeElement,
  isProjectStarterWorksElement,
  isProjectStructureElement,
  missingProjectFields,
  splitFormPages,
  ui,
} from '@nodus/contracts';

/** Вычисляет страницы, обязательные поля текущей страницы и наличие элементов структуры (#468). */
export function useProjectCreatePages(
  form: ProjectTypeForm,
  pageIndex: number,
  values: CustomFieldValues,
  options?: { hideEmptyStarterWorksPage?: boolean },
) {
  const hideEmptyStarter = options?.hideEmptyStarterWorksPage === true;
  const pages = useMemo(() => {
    const raw = splitFormPages(form.fields, ui.projectScheme.forms.defaultFirstPage);
    if (!hideEmptyStarter || raw.length <= 1) return raw;
    // Если отдельная страница состоит только из «Стартовых работ», а стартовых работ нет — не шумим пустым шагом.
    const filtered = raw.filter(
      (page, idx) =>
        idx === 0 ||
        page.elements.length === 0 ||
        !page.elements.every(isProjectStarterWorksElement),
    );
    return filtered.length > 0 ? filtered : raw;
  }, [form.fields, hideEmptyStarter]);

  const safePageIndex = Math.min(pageIndex, Math.max(0, pages.length - 1));
  const currentPage = pages[safePageIndex] ?? {
    id: 'page-0',
    title: ui.projectScheme.forms.defaultFirstPage,
    elements: form.fields,
  };
  const isMultiPage = pages.length > 1;
  const isLastPage = safePageIndex >= pages.length - 1;
  const hasStructure = form.fields.some(isProjectStructureElement);
  const missing = missingProjectFields(form, { customFields: values });
  const currentPageMissing = useMemo(() => {
    const pageFieldIds = new Set(
      formSlots({ fields: currentPage.elements }).map((slot) => slot.fieldId),
    );
    return missing.filter((id) => pageFieldIds.has(id));
  }, [currentPage.elements, missing]);
  const pageHasFolderNodes = currentPage.elements.some(isProjectFolderNodeElement);
  const pageHasStarterWorks = currentPage.elements.some(isProjectStarterWorksElement);

  return {
    pages,
    safePageIndex,
    currentPage,
    isMultiPage,
    isLastPage,
    hasStructure,
    missing,
    currentPageMissing,
    pageHasFolderNodes,
    pageHasStarterWorks,
  };
}
