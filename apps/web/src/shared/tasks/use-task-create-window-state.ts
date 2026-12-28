import { useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { DEFAULT_COMPANY_TIMEZONE, companyDate, hasCreationPreset } from '@nodus/contracts';

import { useCreatableProcessTypes } from '../api/process-types-api.js';
import { useCreateTask } from '../api/task-create.js';
import { useCanManageWorkflows } from '../api/use-can-manage-workflows.js';
import { useAuthStore } from '../auth-store.js';
import { useFileDrop } from '../chat/feed-dropzone.js';
import { useCustomFieldDefinitions } from '../custom-fields/queries.js';
import { useIsMobile } from '../lib/use-mobile.js';
import { resolveTaskCreatePagination } from './task-create-pagination.js';
import { useTaskCreateGuards } from './task-create-closed-project.js';
import { emptyDraft, type TaskCreateDraft, type TaskCreatePrefill } from './task-create-draft.js';
import type { CreateFailure } from './task-create-errors.js';
import { syncDraftPlace } from './task-create-scope.js';
import { useTaskCreateStructure } from './task-create-structure.js';
import {
  EMPTY_FORM,
  computeTaskCreateState,
  createTrackingRefs,
  pruneDraftForForm,
  resolveEffectiveProjectContext,
  resolveWindowTypeAndForm,
  type TaskCreatePreview,
} from './task-create-window-model.js';
import { useProjectPlaces } from './use-project-places.js';
import { useResolvedCreation } from './use-resolved-creation.js';
import {
  makeTaskCreateFileActions,
  useTaskCreateAutoPrefill,
} from './use-task-create-auto-prefill.js';
import { useTaskCreateFiles } from './use-task-create-files.js';

/**
 * Хук состояния и эффектов окна создания задачи (#432, #468, #1808):
 * черновик, рендер-тайм сброс при переоткрытии, подбор формы/ветки старта,
 * формульный автопрефилл, структура проекта, загрузка файлов, пагинация и отправка.
 */
export function useTaskCreateWindowState({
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
  const {
    data: creatable,
    isLoading,
    isFetching: typesFetching,
    isError: typesQueryError,
    refetch: refetchTypes,
  } = useCreatableProcessTypes();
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
  const { types, shownType } = baseResolved;
  const resolved = useResolvedCreation({
    enabled: open && !preview && !resetPending,
    type: shownType,
    projectId,
    nodeId: draft.nodeId,
    parentId: prefill?.parentId ?? null,
  });
  // Пока `resolve-creation` грузится или у активной ветки есть пресет `project`,
  // подавляем только автоподстановку `project` (без цикла ре-рендеров, #1808),
  // но синхронизацию `draft.typeId` и `autoType` с `shownType` выполняем всегда.
  const skipAutoProject = Boolean(
    resolved.active &&
    (resolved.isLoading || (resolved.data && hasCreationPreset(resolved.data.form, 'project'))),
  );
  const synced = shownType
    ? syncDraftPlace(draft, shownType, projectId, projectPlaces, skipAutoProject)
    : null;
  if (open && !preview && !resetPending && synced) {
    trackingRef.current.autoType = synced.autoType;
    setDraft(synced.draft);
  }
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
  // Фоновая ошибка refetch при уже закэшированных типах не должна сносить открытую форму (#1969).
  const typesError = !preview && typesQueryError && creatable === undefined;
  // При повторной попытке после ошибки TanStack Query держит `isPending=false`, но `isFetching=true` (#1969).
  const typesLoading = !preview && (isLoading || (typesError && typesFetching));
  const retryTypes = () => {
    void refetchTypes();
  };
  const formLoading = typesLoading || resolved.isLoading;
  const { formulaProjectId, structureMatchesProject, shownStructure } =
    resolveEffectiveProjectContext(form, projectId, structure);
  const fieldDefs = useMemo(() => definitions ?? [], [definitions]);
  useTaskCreateAutoPrefill({
    open,
    preview: Boolean(preview),
    sessionSeq: shownFor.seq,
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

  const guards = useTaskCreateGuards({
    projectId: preview ? undefined : (formulaProjectId ?? undefined),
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
    failure,
    closeConfirm,
    setCloseConfirm,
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

  return {
    canManage,
    companyToday,
    createPending: create.isPending,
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
  };
}
