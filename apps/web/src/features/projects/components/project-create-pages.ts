import { useMemo } from 'react';
import type {
  CreateProjectBody,
  CustomFieldDefinition,
  CustomFieldValues,
  ProjectCompositionInput,
  ProjectTypeForm,
  ProjectVisibility,
} from '@nodus/contracts';
import {
  createProjectBodySchema,
  ErrorCode,
  errorMessages,
  formSlots,
  isProjectFolderNodeElement,
  isProjectStarterWorksElement,
  isProjectStructureElement,
  missingProjectFields,
  splitFormPages,
  ui,
} from '@nodus/contracts';

import { ApiError } from '../../../shared/api-client.js';
import { compositionErrorText } from '../../../shared/api/error-toast.js';
import {
  isNumberConfirmCancelled,
  numberingErrorText,
} from '../../../shared/custom-fields/number-confirm.js';
import type { MissingCompositionField } from './composition/composition-submit.js';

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

/**
 * Собирает человекочитаемый список незаполненных обязательных полей окна создания проекта
 * для живой подсказки «Не хватает: …» и строгой блокировки кнопок «Далее» / «Создать».
 */
export function collectProjectCreateMissingLabels(params: {
  includeIdentity: boolean;
  name: string;
  typeId: string;
  missingFieldIds: readonly string[];
  definitions: readonly CustomFieldDefinition[];
  includeStructure: boolean;
  missingFolderFields: readonly MissingCompositionField[];
  hasMissingOwnRowFields: boolean;
  includeStarterWorks: boolean;
  hasIncompleteStarterWorks: boolean;
}): string[] {
  const labels: string[] = [];
  if (params.includeIdentity) {
    if (!params.name.trim()) labels.push(ui.projects.fieldName);
    if (!params.typeId) labels.push(ui.projects.fieldType);
  }
  const byId = new Map(params.definitions.map((d) => [d.id, d.name] as const));
  for (const fieldId of params.missingFieldIds) {
    labels.push(byId.get(fieldId) ?? ui.taskCreate.unknownField);
  }
  if (params.includeStructure) {
    if (params.missingFolderFields.length > 0) {
      for (const item of params.missingFolderFields) {
        labels.push(`${item.folderName} (${item.fieldName})`);
      }
    } else if (params.hasMissingOwnRowFields) {
      labels.push(ui.projectScheme.forms.composition.missingRowFieldsHint);
    }
  }
  if (params.includeStarterWorks && params.hasIncompleteStarterWorks) {
    labels.push(ui.projectScheme.forms.composition.worksAssigneeRequired);
  }
  return labels;
}

/** Форматирует ошибку создания проекта (номера, лимиты/папки состава, стандартный код). */
export function formatProjectCreateError(failure: unknown): string | null {
  if (isNumberConfirmCancelled(failure)) return null;
  return (
    numberingErrorText(failure) ??
    compositionErrorText(failure) ??
    (failure instanceof ApiError
      ? (errorMessages[failure.code as ErrorCode] ?? ui.common.saveError)
      : ui.common.saveError)
  );
}

/** Собирает и валидирует тело запроса создания проекта из состояния формы (#468). */
export function parseProjectCreateBody(input: {
  form: ProjectTypeForm;
  name: string;
  description: string;
  typeId: string;
  portfolioId: string | null;
  managerId: string;
  assistantIds: string[];
  observerIds: string[];
  visibility: ProjectVisibility;
  endDate: string | null;
  values: CustomFieldValues;
  hasComposition: boolean;
  composition: ProjectCompositionInput | null;
}): CreateProjectBody | null {
  const formIds = new Set(formSlots(input.form).map((slot) => slot.fieldId));
  const customFields = Object.fromEntries(
    Object.entries(input.values).filter(([fieldId]) => formIds.has(fieldId)),
  );
  const parsed = createProjectBodySchema.safeParse({
    name: input.name.trim(),
    description: input.description.trim() || undefined,
    typeId: input.typeId,
    portfolioId: input.portfolioId,
    managerId: input.managerId || undefined,
    assistantIds: input.assistantIds,
    observers: input.observerIds,
    visibility: input.visibility,
    endDate: input.endDate,
    ...(Object.keys(customFields).length > 0 ? { customFields } : {}),
    ...(input.hasComposition &&
    input.composition &&
    (input.composition.folders.length > 0 || (input.composition.workOverrides?.length ?? 0) > 0)
      ? { composition: input.composition }
      : {}),
  });
  return parsed.success ? parsed.data : null;
}

/** Вычисляет доступность кнопок «Далее» / «Создать» и живую подсказку «Не хватает: …». */
export function computeProjectCreateBlockers(params: {
  safePageIndex: number;
  isLastPage: boolean;
  isPending: boolean;
  hasTypes: boolean;
  name: string;
  typeId: string;
  missing: readonly string[];
  currentPageMissing: readonly string[];
  definitions: readonly CustomFieldDefinition[];
  hasStructure: boolean;
  pageHasFolderNodes: boolean;
  missingFolderFields: readonly MissingCompositionField[];
  hasMissingOwnRowFields: boolean;
  hasStarterWorksBlock: boolean;
  pageHasStarterWorks: boolean;
  hasIncompleteStarterWorks: boolean;
}) {
  const pageBlockers = collectProjectCreateMissingLabels({
    includeIdentity: params.safePageIndex === 0,
    name: params.name,
    typeId: params.typeId,
    missingFieldIds: params.currentPageMissing,
    definitions: params.definitions,
    includeStructure: params.pageHasFolderNodes,
    missingFolderFields: params.missingFolderFields,
    hasMissingOwnRowFields: params.hasMissingOwnRowFields,
    includeStarterWorks: params.pageHasStarterWorks,
    hasIncompleteStarterWorks: params.hasIncompleteStarterWorks,
  });
  const allBlockers = collectProjectCreateMissingLabels({
    includeIdentity: true,
    name: params.name,
    typeId: params.typeId,
    missingFieldIds: params.missing,
    definitions: params.definitions,
    includeStructure: params.hasStructure,
    missingFolderFields: params.missingFolderFields,
    hasMissingOwnRowFields: params.hasMissingOwnRowFields,
    includeStarterWorks: params.hasStarterWorksBlock,
    hasIncompleteStarterWorks: params.hasIncompleteStarterWorks,
  });
  const active = params.isLastPage ? allBlockers : pageBlockers;
  return {
    disableNext: pageBlockers.length > 0,
    canSubmit: !params.isPending && params.hasTypes && allBlockers.length === 0,
    missingHint:
      params.hasTypes && active.length > 0 ? `${ui.taskCreate.missing} ${active.join(', ')}` : null,
  };
}
