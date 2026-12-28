import {
  useEffect,
  useMemo,
  type Dispatch,
  type FormEvent,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import {
  TASK_TITLE_MAX_LENGTH,
  isTitleHidden,
  type CreationForm,
  type CustomFieldDefinition,
  type TaskListItem,
} from '@nodus/contracts';

import { missingFor, type TaskCreateDraft } from './task-create-draft.js';
import type { PendingCreateFile } from './task-create-files.js';
import {
  applyAuthorDepartmentDefaults,
  authorDepartmentPrefill,
  mergeFormulaPrefillIntoDraft,
  withTitleSlot,
  type TaskCreateTrackingRefs,
} from './task-create-window-model.js';
import { useCreationFormulaPrefill } from './use-creation-formula-prefill.js';

/**
 * Автозаполнение черновика окна создания задачи (#632, #437, #495):
 * применяет формульные префиллы, подразделение автора по умолчанию и сбрасывает
 * очередь файлов (`ObjectURL` + `AbortController`) при закрытии или новой сессии.
 */
export function useTaskCreateAutoPrefill(params: {
  open: boolean;
  preview: boolean;
  /** Счётчик открытий окна (сбрасывает очередь прикреплённых файлов, НЕ зависит от смены ветки старта). */
  sessionSeq?: number;
  /** Счётчик перезапуска префиллов (растёт при открытии окна и при смене ветки старта). */
  seq: number;
  form: CreationForm;
  hostKind: 'task' | 'letter';
  formulaProjectId: string | null;
  nodeId: string | null;
  parentId: string | null;
  fieldDefs: readonly CustomFieldDefinition[];
  authorDepartmentId: string | null | undefined;
  trackingRef: MutableRefObject<TaskCreateTrackingRefs>;
  setDraft: Dispatch<SetStateAction<TaskCreateDraft>>;
  resetCreateFiles: () => void;
}) {
  const {
    open,
    preview,
    sessionSeq,
    seq,
    form,
    hostKind,
    formulaProjectId,
    nodeId,
    parentId,
    fieldDefs,
    authorDepartmentId,
    trackingRef,
    setDraft,
    resetCreateFiles,
  } = params;

  const formulaPrefill = useCreationFormulaPrefill({
    slots: withTitleSlot(form),
    hostKind,
    projectId: formulaProjectId,
    nodeId,
    parentId,
    enabled: open && !preview,
  });

  useEffect(() => {
    if (formulaPrefill.version === 0) return;
    setDraft((prev) =>
      mergeFormulaPrefillIntoDraft(prev, formulaPrefill.values, trackingRef.current),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- версия и seq — сигналы применения
  }, [formulaPrefill.version, seq]);

  const authorDeptDefaults = useMemo(
    () => authorDepartmentPrefill(form, fieldDefs, authorDepartmentId),
    [form, fieldDefs, authorDepartmentId],
  );

  useEffect(() => {
    if (!open || Object.keys(authorDeptDefaults).length === 0) return;
    setDraft((prev) =>
      applyAuthorDepartmentDefaults(prev, authorDeptDefaults, trackingRef.current.touched),
    );
  }, [open, seq, authorDeptDefaults, setDraft, trackingRef]);

  const fileResetSeq = sessionSeq ?? seq;
  useEffect(() => {
    if (!open) resetCreateFiles();
  }, [open, resetCreateFiles]);

  useEffect(() => {
    if (open && fileResetSeq > 0) resetCreateFiles();
  }, [open, fileResetSeq, resetCreateFiles]);
}

/** Создаёт колбэки повтора загрузки упавших файлов, открытия созданной задачи и навигации (#495). */
export function makeTaskCreateFileActions(params: {
  createFiles: {
    createdTask: TaskListItem | null;
    uploading: boolean;
    hadUploadFailure?: boolean;
    files: readonly PendingCreateFile[];
    inlineError: string | null;
    addFiles: (files: readonly File[]) => void;
    removeFile: (localId: string) => void;
    uploadToTask: (task: TaskListItem) => Promise<boolean>;
  };
  onCreated?: (task: TaskListItem) => void;
  onClose: () => void;
  preview: boolean;
  dirty: boolean;
  createPending: boolean;
  setCloseConfirm: (open: boolean) => void;
  shownType: unknown;
  safePageIndex: number;
  pagesCount: number;
  form: CreationForm;
  pageForm: CreationForm;
  draft: TaskCreateDraft;
  setInvalidKeys: (keys: ReadonlySet<string>) => void;
  setPageIndex: (idx: number) => void;
}) {
  const { createFiles } = params;
  const openCreatedTask = () => {
    if (createFiles.createdTask) params.onCreated?.(createFiles.createdTask);
    params.onClose();
  };
  const retryFailedFiles = () => {
    if (!createFiles.createdTask || createFiles.uploading) return;
    const task = createFiles.createdTask;
    void createFiles.uploadToTask(task).then((allOk) => {
      if (!allOk) return;
      params.onCreated?.(task);
      params.onClose();
    });
  };
  const requestClose = () => {
    if (createFiles.createdTask) {
      openCreatedTask();
      return;
    }
    if (!params.preview && params.dirty && !params.createPending && !createFiles.uploading) {
      params.setCloseConfirm(true);
      return;
    }
    params.onClose();
  };
  const goNextPage = () => {
    if (!params.preview && params.shownType) {
      const titleTrimmed = params.draft.title.trim();
      const titleBad =
        params.safePageIndex === 0 &&
        !isTitleHidden(params.form) &&
        (!titleTrimmed || titleTrimmed.length > TASK_TITLE_MAX_LENGTH);
      const pageMissing = missingFor(params.pageForm, params.draft);
      if (titleBad || pageMissing.length > 0) {
        params.setInvalidKeys(new Set(pageMissing));
        return;
      }
    }
    params.setInvalidKeys(new Set());
    params.setPageIndex(Math.min(params.pagesCount - 1, params.safePageIndex + 1));
  };
  const fileBodyProps = {
    pendingFiles: createFiles.files,
    filesInlineError: createFiles.inlineError,
    partialTaskCreated: Boolean(createFiles.createdTask),
    partialUploadFailed: Boolean(createFiles.hadUploadFailure),
    filesUploading: createFiles.uploading,
    onAddFiles: createFiles.addFiles,
    onRemoveFile: createFiles.removeFile,
    onRetryFailedFiles: retryFailedFiles,
    onOpenCreatedTask: openCreatedTask,
  };
  const resolveSubmit = (
    isLastPage: boolean,
    fixable: boolean,
    fixAndCreate: (event: FormEvent) => void,
    submit: (event: FormEvent) => void,
  ) => {
    if (createFiles.createdTask) {
      return (event: FormEvent) => {
        event.preventDefault();
        retryFailedFiles();
      };
    }
    if (isLastPage) return fixable ? fixAndCreate : submit;
    return (event: FormEvent) => {
      event.preventDefault();
      goNextPage();
    };
  };
  return { requestClose, goNextPage, fileBodyProps, resolveSubmit };
}
