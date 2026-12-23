import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';
import { Dialog, DialogContent, DialogTitle } from '@nodus/ui/components/dialog';

import { FileDropOverlay } from '../chat/feed-dropzone.js';
import { FormStepperHeader, FormUnsavedCloseDialog } from '../forms/form-stepper.js';
import { TaskChecklistSheet } from './task-checklist-sheet.js';
import { TaskCreateActions } from './task-create-actions.js';
import { TaskCreateDialogBody } from './task-create-dialog-body.js';
import { withChecklist, type TaskCreatePrefill } from './task-create-draft.js';
import { handleCreateDialogEscape, type TaskCreatePreview } from './task-create-window-model.js';
import { useTaskCreateWindowState } from './use-task-create-window-state.js';

export type { TaskCreatePreview };

/**
 * Единое окно создания задачи (#432, В1/Р9): верх зафиксирован — строка
 * названия с крестиком и тип, низ — форма выбранного типа, перестраивается
 * на лету. Значения живут в черновике по ключу слота: смена типа не стирает
 * совместимое. «Создать» неактивна, пока пусто название или обязательное
 * поле; живая строка «Не хватает: …» — `aria-describedby`. Создание
 * пессимистичное: номер, стадию и скрытые значения назначает сервер.
 *
 * Правый край ровный (вердикт владельца 26.10.2026): крестик — кнопка-иконка
 * по центру строки названия, ⚙ типа — такая же кнопка в той же колонке, поле
 * названия и поле типа кончаются на одной вертикали. Клик мимо окно не
 * закрывает (канон заполняемых окон); Esc сначала закрывает вложенный лист
 * чек-листа и ввод плана — Radix ловит Esc на document в capture раньше их
 * обработчиков, поэтому гасим его здесь (`onEscapeKeyDown`, gotchas).
 *
 * `preview` — «Посмотреть окно» редактора: настоящее окно по центру экрана с
 * черновой формой, поля живые (видно «Не хватает»), отправки нет.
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
    closeConfirm,
    setCloseConfirm,
    projectId,
    projectPlaces,
    trackingRef,
    types,
    shownType,
    resolved,
    form,
    typesLoading,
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
    submit,
    editDraft,
    failure,
    fixable,
    notice,
    fixing,
    fixAndCreate,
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

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => !next && requestClose()}>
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
            onSubmit={resolveSubmit(isLastPage, fixable, fixAndCreate, submit)}
            className={cn(
              'relative flex min-w-0 flex-col',
              isMobile ? 'min-h-0 flex-1' : 'max-h-[80vh]',
            )}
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
              projectPlaces={projectPlaces}
              fieldDefs={fieldDefs}
              shownInvalidKeys={shownInvalidKeys}
              companyToday={companyToday}
              structure={shownStructure}
              failure={failure}
              notice={notice}
              pastDateKeys={pastDateKeys}
              missingCount={missingCount}
              missingText={missingText}
              trackingRef={trackingRef}
              editDraft={editDraft}
              setInvalidKeys={setInvalidKeys}
              setPageIndex={setPageIndex}
              setChecklistOpen={setChecklistOpen}
              setExpanded={setExpanded}
              requestClose={requestClose}
              onLeave={onClose}
              {...fileBodyProps}
            />

            <TaskCreateActions
              onClose={requestClose}
              disabled={
                !canSubmit ||
                formLoading ||
                resolved.isError ||
                createPending ||
                createFiles.uploading ||
                Boolean(createFiles.createdTask) ||
                fixing
              }
              fixing={fixing}
              fixable={fixable}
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
              onChange={(items) => editDraft(withChecklist(draft, items))}
              onClose={() => setChecklistOpen(false)}
            />
          </form>
        </DialogContent>
      </Dialog>
      <FormUnsavedCloseDialog
        open={closeConfirm}
        onStay={() => setCloseConfirm(false)}
        onDiscard={() => {
          setCloseConfirm(false);
          onClose();
        }}
      />
    </>
  );
}
