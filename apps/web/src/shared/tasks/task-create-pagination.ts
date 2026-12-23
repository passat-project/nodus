import { isFormDecor, splitFormPages, ui } from '@nodus/contracts';
import type { CreationForm } from '@nodus/contracts';

import { dialogWidthClass } from '../forms/form-stepper.js';
import { wideWindow } from './task-create-window-model.js';

/** Вычисляет видимую форму, разбиение на страницы и класс ширины окна создания задачи (#468). */
export function resolveTaskCreatePagination(
  form: CreationForm,
  compact: boolean,
  pageIndex: number,
) {
  const visibleForm = compact
    ? {
        ...form,
        fields: form.fields.filter(
          (s) =>
            !isFormDecor(s) && (s.required || ['assignee', 'deadline', 'project'].includes(s.key)),
        ),
      }
    : form;
  const pages = compact
    ? [
        {
          id: 'page-0',
          title: ui.projectScheme.forms.defaultFirstPage,
          elements: visibleForm.fields,
        },
      ]
    : splitFormPages(visibleForm.fields, ui.projectScheme.forms.defaultFirstPage);
  const safePageIndex = Math.min(pageIndex, Math.max(0, pages.length - 1));
  const currentPage = pages[safePageIndex] ?? {
    id: 'page-0',
    title: ui.projectScheme.forms.defaultFirstPage,
    elements: visibleForm.fields,
  };
  const pageForm = { ...visibleForm, fields: currentPage.elements };
  const isMultiPage = pages.length > 1;
  const isLastPage = safePageIndex >= pages.length - 1;
  const widthClass =
    form.windowWidth === 'wide' || isMultiPage
      ? dialogWidthClass(form.windowWidth, isMultiPage)
      : wideWindow(form)
        ? 'max-w-2xl'
        : 'max-w-lg';
  return { pages, safePageIndex, pageForm, isMultiPage, isLastPage, widthClass };
}
