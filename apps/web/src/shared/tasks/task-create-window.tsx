import { useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { DEFAULT_COMPANY_TIMEZONE, companyDate, ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';
import { Dialog, DialogContent, DialogTitle } from '@nodus/ui/components/dialog';

import { useAuthStore } from '../auth-store.js';
import { useCreatableProcessTypes } from '../api/process-types-api.js';
import { useCreateTask } from '../api/task-create.js';
import { useCanManageWorkflows } from '../api/use-can-manage-workflows.js';
import { useCustomFieldDefinitions } from '../custom-fields/queries.js';
import { FileDropOverlay, useFileDrop } from '../chat/feed-dropzone.js';
import { FormStepperHeader, FormUnsavedCloseDialog } from '../forms/form-stepper.js';
import { TaskChecklistSheet } from './task-checklist-sheet.js';
import { useTaskCreateFiles } from './use-task-create-files.js';
import { TaskCreateActions } from './task-create-actions.js';
import { resolveTaskCreatePagination, TaskCreateDialogBody } from './task-create-dialog-body.js';
import {
  emptyDraft,
  withChecklist,
  type TaskCreateDraft,
  type TaskCreatePrefill,
} from './task-create-draft.js';
import { type CreateFailure } from './task-create-errors.js';
import { useIsMobile } from '../lib/use-mobile.js';
import { useTaskCreateSecretFix } from './task-create-secret-fix.js';
import { useTaskCreateStructure } from './task-create-structure.js';
import { useProjectPlaces } from './use-project-places.js';
import { useResolvedCreation } from './use-resolved-creation.js';
import { taskCreateSubmit } from './task-create-submit.js';
import {
  makeTaskCreateFileActions,
  useTaskCreateAutoPrefill,
} from './use-task-create-auto-prefill.js';
import {
  EMPTY_FORM,
  computeTaskCreateState,
  createTrackingRefs,
  handleCreateDialogEscape,
  pruneDraftForForm,
  resolveEffectiveProjectContext,
  resolveWindowTypeAndForm,
  type TaskCreatePreview,
} from './task-create-window-model.js';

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
  const queryClient = useQueryClient();
  const authUser = useAuthStore((state) => state.user);
  const companyTimezone = authUser?.companyTimezone ?? DEFAULT_COMPANY_TIMEZONE;
  const companyToday = companyDate(new Date(), companyTimezone);
  const canManage = useCanManageWorkflows();
  const create = useCreateTask();
  const { data: creatable, isLoading } = useCreatableProcessTypes();
  const { data: definitions } = useCustomFieldDefinitions('task');
  const initial = useMemo(() => emptyDraft(prefill ?? {}), [prefill]);
  const [draft, setDraft] = useState<TaskCreateDraft>(initial);
  const [invalidKeys, setInvalidKeys] = useState<ReadonlySet<string>>(new Set());
  const [failure, setFailure] = useState<CreateFailure | null>(null);
  const [checklistOpen, setChecklistOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [pageIndex, setPageIndex] = useState(0);
  const [closeConfirm, setCloseConfirm] = useState(false);
  /** Отслеживание смены ветки старта (смена проекта/папки): сохраняет общие поля и перезапускает префилл. */
  const [branchTrack, setBranchTrack] = useState<{ key: string | null; seq: number }>({
    key: null,
    seq: 0,
  });
  const createFiles = useTaskCreateFiles();
  const projectId = (draft.values.project as string | undefined) ?? prefill?.projectId;
  const structure = useTaskCreateStructure(projectId, prefill?.parentId);
  // «Где создаётся» (#665): место решает, какие типы предлагать, и
  // подставляет единственный проект под тип.
  const projectPlaces = useProjectPlaces();
  // След формульного префилла (Р12) и автоподстановок: сбрасывается при
  // каждом открытии окна (A8-4).
  const trackingRef = useRef(createTrackingRefs());

  // Чистое окно при каждом открытии и смене заполнения (плюсик другой
  // колонки) — рендер-тайм сброс, канон React (аудит #45). `seq` — сигнал
  // «черновик пересоздан»: эффект префилла обязан примениться заново, иначе
  // после переоткрытия окно останется без формульных значений.
  const [shownFor, setShownFor] = useState({ open, initial, seq: 0 });
  // Сброс в этом же рендере: `draft` ещё старый, поэтому блок подстановки
  // типа ниже обязан молчать — иначе он затрёт `initial` (проект из префилла)
  // и окно покажет «Без проекта».
  const resetPending = shownFor.open !== open || (open && shownFor.initial !== initial);
  if (resetPending) {
    setShownFor({ open, initial, seq: shownFor.seq + 1 });
    if (open) {
      setDraft(initial);
      setInvalidKeys(new Set());
      setFailure(null);
      setChecklistOpen(false);
      setExpanded(false);
      setPageIndex(0);
      setCloseConfirm(false);
      setBranchTrack({ key: null, seq: 0 });
      trackingRef.current = createTrackingRefs();
    }
  }

  // Предпросмотр редактора показывает выбранный тип всегда: место ещё не
  // выбрано, фильтровать нечего (#665).
  const baseResolved = resolveWindowTypeAndForm({
    creatable,
    preview,
    draft,
    nodes: structure.nodes,
    projectId,
    projectPlaces,
    preferredTypeId: prefill?.typeId ?? null,
  });
  const { types, shownType, synced } = baseResolved;
  if (open && !preview && !resetPending && synced) {
    trackingRef.current.autoType = synced.autoType;
    setDraft(synced.draft);
  }
  const resolved = useResolvedCreation({
    enabled: open && !preview && !resetPending,
    type: shownType,
    projectId,
    nodeId: draft.nodeId,
    parentId: prefill?.parentId ?? null,
  });
  const form =
    preview?.form ?? (resolved.active ? (resolved.data?.form ?? EMPTY_FORM) : baseResolved.form);
  const resolvedKey =
    resolved.active && resolved.data
      ? `${shownType?.id ?? ''}:${resolved.data.branchId ?? '__default__'}`
      : null;
  if (
    open &&
    !preview &&
    !resetPending &&
    resolvedKey !== null &&
    resolvedKey !== branchTrack.key
  ) {
    const switched = branchTrack.key !== null;
    setBranchTrack({ key: resolvedKey, seq: branchTrack.seq + 1 });
    if (switched && resolved.data) {
      trackingRef.current.autoFilled = {};
      setDraft((prev) => pruneDraftForForm(prev, resolved.data!.form));
      setInvalidKeys(new Set());
      setPageIndex(0);
    }
  }
  const typesLoading = !preview && isLoading;
  const formLoading = typesLoading || resolved.isLoading;
  const { formulaProjectId, structureMatchesProject, shownStructure } =
    resolveEffectiveProjectContext(form, projectId, structure);
  const fieldDefs = useMemo(() => definitions ?? [], [definitions]);
  useTaskCreateAutoPrefill({
    open,
    preview: Boolean(preview),
    seq: shownFor.seq + branchTrack.seq,
    form,
    hostKind: shownType?.category === 'letter' ? 'letter' : 'task',
    formulaProjectId,
    nodeId: structureMatchesProject ? draft.nodeId : null,
    parentId: prefill?.parentId ?? null,
    fieldDefs,
    authorDepartmentId: authUser?.departmentId,
    trackingRef,
    setDraft,
    resetCreateFiles: createFiles.reset,
  });

  const {
    pastDateKeys,
    shownInvalidKeys,
    canSubmit,
    missingText,
    missingCount,
    dirty: draftDirty,
  } = computeTaskCreateState({
    shownType,
    form,
    draft,
    initial,
    autoTypeId: trackingRef.current.autoType,
    fieldDefs,
    invalidKeys,
    structureRequired: shownStructure.required,
    structureLoading: shownStructure.loading,
    preview: Boolean(preview),
    companyTimezone,
  });
  const dirty = draftDirty || createFiles.files.length > 0;
  const filesEnabled = !preview && form.chips.includes('files');
  const fileDrop = useFileDrop(createFiles.addFiles, !filesEnabled || createFiles.uploading);

  const { submit, retryCreate, editDraft } = taskCreateSubmit({
    create,
    draft,
    prefill,
    form,
    canSubmit,
    setDraft,
    setFailure,
    setInvalidKeys,
    queryClient,
    onClose,
    uploadFiles:
      filesEnabled && createFiles.files.length > 0 ? createFiles.uploadToTask : undefined,
  });

  const { fixable, notice, fixing, fixAndCreate } = useTaskCreateSecretFix({
    failure,
    create,
    retryCreate,
  });

  const isMobile = useIsMobile();
  const compact = isMobile && !expanded;
  const { pages, safePageIndex, pageForm, isLastPage, widthClass } = useMemo(
    () => resolveTaskCreatePagination(form, compact, pageIndex),
    [form, compact, pageIndex],
  );

  const { requestClose, goNextPage, fileBodyProps, resolveSubmit } = makeTaskCreateFileActions({
    createFiles,
    onCreated: prefill?.onCreated,
    onClose,
    preview: Boolean(preview),
    dirty,
    createPending: create.isPending,
    setCloseConfirm,
    shownType,
    safePageIndex,
    pagesCount: pages.length,
    form,
    pageForm,
    draft,
    setInvalidKeys,
    setPageIndex,
  });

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
                create.isPending ||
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
