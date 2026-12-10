import {
  ErrorCode,
  errorMessages,
  isFormDecor,
  isTitleHidden,
  splitFormPages,
  ui,
} from '@nodus/contracts';
import type { CreationForm, CustomFieldDefinition, ProcessType } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { dialogWidthClass } from '../forms/form-stepper.js';
import {
  withNode,
  withTitle,
  type TaskCreateDraft,
  type TaskCreatePrefill,
} from './task-create-draft.js';
import type { CreateFailure } from './task-create-errors.js';
import { TaskCreateChips } from './task-create-chips.js';
import { TaskCreateFormBody } from './task-create-form-body.js';
import { TaskCreateHead } from './task-create-head.js';
import { TaskCreateFailure } from './task-create-secret-members.js';
import { FormSkeleton } from './task-create-skeleton.js';
import { TaskCreateSourceLink } from './task-create-source-link.js';
import { TaskCreateStructure, type useTaskCreateStructure } from './task-create-structure.js';
import { chooseTypeAtPlace, type ProjectPlaceRef } from './task-create-scope.js';
import { TaskCreateTypeField } from './task-create-type-field.js';
import {
  TITLE_KEY,
  applyManualFieldChange,
  wideWindow,
  type TaskCreatePreview,
  type TaskCreateTrackingRefs,
} from './task-create-window-model.js';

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

/** Прокручиваемое тело окна создания задачи (`TaskCreateWindow`) с учётом текущей страницы (#468). */
export function TaskCreateDialogBody({
  safePageIndex,
  isLastPage,
  compact,
  isMobile,
  canManage,
  preview,
  dirty,
  typesLoading,
  types,
  shownType,
  form,
  pageForm,
  draft,
  prefill,
  projectId,
  projectPlaces,
  fieldDefs,
  shownInvalidKeys,
  companyToday,
  structure,
  failure,
  notice,
  pastDateKeys,
  missingCount,
  missingText,
  trackingRef,
  editDraft,
  setInvalidKeys,
  setPageIndex,
  setChecklistOpen,
  setExpanded,
  requestClose,
  onLeave,
}: {
  safePageIndex: number;
  isLastPage: boolean;
  compact: boolean;
  isMobile: boolean;
  canManage: boolean;
  preview?: TaskCreatePreview;
  dirty: boolean;
  typesLoading: boolean;
  types: ProcessType[];
  shownType: ProcessType | undefined;
  form: CreationForm;
  pageForm: CreationForm;
  draft: TaskCreateDraft;
  prefill: TaskCreatePrefill | null;
  projectId: string | undefined;
  projectPlaces: readonly ProjectPlaceRef[];
  fieldDefs: readonly CustomFieldDefinition[];
  shownInvalidKeys: ReadonlySet<string>;
  companyToday: string;
  structure: ReturnType<typeof useTaskCreateStructure>;
  failure: CreateFailure | null;
  notice: { names: readonly string[]; canFix: boolean; projectName?: string };
  pastDateKeys: readonly string[];
  missingCount: number;
  missingText: string;
  trackingRef: { current: TaskCreateTrackingRefs };
  editDraft: (next: TaskCreateDraft) => void;
  setInvalidKeys: (keys: ReadonlySet<string>) => void;
  setPageIndex: (idx: number) => void;
  setChecklistOpen: (open: boolean) => void;
  setExpanded: (expanded: boolean) => void;
  requestClose: () => void;
  onLeave: () => void;
}) {
  return (
    <div
      data-mobile-form-body=""
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4 pb-3 [overflow-anchor:none]"
    >
      {safePageIndex === 0 ? (
        <>
          <TaskCreateHead
            title={draft.title}
            hidden={isTitleHidden(form)}
            typeLabel={shownType?.name}
            onTitle={(title) => {
              trackingRef.current.touched.add(TITLE_KEY);
              editDraft(withTitle(draft, title));
            }}
            onClose={requestClose}
          />
          <TaskCreateSourceLink
            contextLabel={prefill?.contextLabel}
            url={prefill?.sourceMessageUrl}
          />
          <TaskCreateTypeField
            types={types}
            value={shownType?.id ?? ''}
            disabled={Boolean(preview) || typesLoading || types.length === 0}
            showSettings={!isMobile && canManage && !preview}
            dirty={dirty}
            onChange={(typeId) => {
              trackingRef.current.autoType = null;
              editDraft(chooseTypeAtPlace(draft, typeId, types, projectId, projectPlaces));
              setInvalidKeys(new Set());
              setPageIndex(0);
            }}
            onLeave={onLeave}
          />
        </>
      ) : null}

      {typesLoading ? (
        <FormSkeleton />
      ) : shownType ? (
        <TaskCreateFormBody
          type={shownType}
          form={pageForm}
          values={draft.values}
          definitions={fieldDefs}
          invalidKeys={shownInvalidKeys}
          companyToday={companyToday}
          onChange={(key, value) =>
            editDraft(applyManualFieldChange(draft, key, value, trackingRef.current))
          }
        />
      ) : (
        <p className="text-sm text-muted-foreground">{ui.taskCreate.noTypes}</p>
      )}

      {isLastPage ? (
        <>
          <TaskCreateStructure
            structure={structure}
            value={draft.nodeId}
            onChange={(nodeId) => editDraft(withNode(draft, nodeId))}
          />
          <TaskCreateChips
            chips={compact ? [] : form.chips}
            draft={draft}
            onChange={editDraft}
            onOpenChecklist={() => setChecklistOpen(true)}
          />
        </>
      ) : null}
      {compact ? (
        <Button
          type="button"
          variant="outline"
          className="min-h-12 w-full"
          onClick={() => setExpanded(true)}
        >
          {ui.mobile.card.allFields}
        </Button>
      ) : null}

      {failure ? <TaskCreateFailure failure={failure} {...notice} /> : null}
      {pastDateKeys.length > 0 ? (
        <p id="task-create-past-date" className="text-xs text-danger" aria-live="polite">
          {errorMessages[ErrorCode.PROCESS_TYPE_DATE_IN_PAST]}
        </p>
      ) : null}
      {missingCount > 0 ? (
        <p id="task-create-missing" className="text-xs text-muted-foreground" aria-live="polite">
          {ui.taskCreate.missing} <span className="text-foreground">{missingText}</span>
        </p>
      ) : null}
    </div>
  );
}
