import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';
import { Dialog, DialogContent, DialogTitle } from '@nodus/ui/components/dialog';

import { FileDropOverlay } from '../chat/feed-dropzone.js';
import { FormStepperHeader } from '../forms/form-stepper.js';
import { TaskChecklistSheet } from './task-checklist-sheet.js';
import { TaskCreateActions } from './task-create-actions.js';
import { TaskCreateDialogBody } from './task-create-dialog-body.js';
import { TaskCreateBodyAlerts } from './task-create-dialog-parts.js';
import { withChecklist, type TaskCreatePrefill } from './task-create-draft.js';
import { handleCreateDialogEscape, type TaskCreatePreview } from './task-create-window-model.js';
import { useTaskCreateWindowState } from './use-task-create-window-state.js';

export type { TaskCreatePreview };

/**
 * Единое окно создания задачи (#432, В1/Р9): заголовок, тип и форма слотов типа
 * (перестраивается на лету, черновик сохраняет совместимое). Создание пессимистичное;
 * при выборе внешних сотрудников в закрытом проекте запрашивает подтверждение (#1794).
 */
export function TaskCreateWindow({
  open,
  prefill,
  preview,
  onClose,
}: {
  open: boolean;
  prefill: TaskCreatePrefill | null;
  preview?: TaskCreatePreview;
  onClose: () => void;
}) {
  const {
    canManage,
    companyToday,
    createPending,
    draft,
    checklistOpen,
    setChecklistOpen,
    setExpanded,
    setPageIndex,
    setInvalidKeys,
    projectId,
    projectPlaces,
    trackingRef,
    types,
    shownType,
    resolved,
    form,
    typesLoading,
    typesError,
    retryTypes,
    formLoading,
    shownStructure,
    fieldDefs,
    pastDateKeys,
    shownInvalidKeys,
    canSubmit,
    missingText,
    missingCount,
    dirty,
    fileDrop,
    failure,
    guards,
    isMobile,
    compact,
    pages,
    safePageIndex,
    pageForm,
    isLastPage,
    widthClass,
    createFiles,
    requestClose,
    goNextPage,
    fileBodyProps,
    resolveSubmit,
  } = useTaskCreateWindowState({ open, prefill, preview, onClose });

  const canSubmitDisabled =
    !canSubmit ||
    formLoading ||
    typesError ||
    resolved.isError ||
    createPending ||
    createFiles.uploading ||
    Boolean(createFiles.createdTask) ||
    guards.fixing;
  const formClass = cn(
    'relative flex min-w-0 flex-col',
    isMobile ? 'min-h-0 flex-1' : 'max-h-[80vh]',
  );

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => !next && !guards.confirmOpen && requestClose()}>
        <DialogContent
          data-mobile-form-actions=""
          data-mobile-expanded={isMobile && !compact ? '' : undefined}
          className={cn(
            'gap-0 overflow-hidden p-0',
            widthClass,
            isMobile &&
              (compact
                ? 'max-h-[88dvh]'
                : 'h-dvh max-h-dvh rounded-none pt-[env(safe-area-inset-top,0px)]'),
          )}
          aria-describedby={undefined}
          showCloseButton={false}
          onInteractOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) =>
            handleCreateDialogEscape(event, checklistOpen, () => setChecklistOpen(false))
          }
        >
          <DialogTitle className="sr-only">{ui.taskCreate.title}</DialogTitle>
          <form
            {...fileDrop.handlers}
            onSubmit={resolveSubmit(
              isLastPage,
              guards.fixable,
              guards.fixAndCreate,
              guards.guardedSubmit,
            )}
            className={formClass}
          >
            <FileDropOverlay active={fileDrop.active} label={ui.tasks.files.dropTitle} />
            <FormStepperHeader
              pages={pages}
              currentIndex={safePageIndex}
              onSelectPage={(idx) => {
                setInvalidKeys(new Set());
                setPageIndex(idx);
              }}
            />
            <TaskCreateDialogBody
              safePageIndex={safePageIndex}
              isLastPage={isLastPage}
              compact={compact}
              isMobile={isMobile}
              canManage={canManage}
              preview={preview}
              dirty={dirty}
              typesLoading={typesLoading}
              typesError={typesError}
              onRetryTypes={retryTypes}
              formLoading={formLoading}
              resolveError={resolved.isError}
              onRetryResolve={resolved.retry}
              types={types}
              shownType={shownType}
              form={form}
              pageForm={pageForm}
              draft={draft}
              prefill={prefill}
              projectId={projectId}
              projectContext={guards.projectContext}
              projectPlaces={projectPlaces}
              fieldDefs={fieldDefs}
              shownInvalidKeys={shownInvalidKeys}
              companyToday={companyToday}
              structure={shownStructure}
              trackingRef={trackingRef}
              editDraft={guards.editDraft}
              setInvalidKeys={setInvalidKeys}
              setPageIndex={setPageIndex}
              setChecklistOpen={setChecklistOpen}
              setExpanded={setExpanded}
              requestClose={requestClose}
              onLeave={onClose}
              {...fileBodyProps}
            />

            <TaskCreateBodyAlerts
              failure={failure}
              notice={guards.notice}
              pastDateKeys={pastDateKeys}
              missingCount={missingCount}
              missingText={missingText}
            />

            <TaskCreateActions
              onClose={requestClose}
              disabled={canSubmitDisabled}
              fixing={guards.fixing}
              fixable={guards.fixable}
              missingCount={missingCount}
              pageIndex={safePageIndex}
              pageCount={pages.length}
              onPrevPage={() => setPageIndex((prev) => Math.max(0, prev - 1))}
              onNextPage={goNextPage}
            />
            {preview ? (
              <p className="px-4 pb-3 text-xs text-muted-foreground">{ui.taskCreate.previewNote}</p>
            ) : null}

            <TaskChecklistSheet
              open={checklistOpen}
              items={draft.checklist}
              onChange={(items) => guards.editDraft(withChecklist(draft, items))}
              onClose={() => setChecklistOpen(false)}
            />
          </form>
        </DialogContent>
      </Dialog>
      {guards.dialogs}
    </>
  );
}
