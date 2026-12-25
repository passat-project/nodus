import { useCallback, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import {
  extractProjectSchemeLayoutPatch,
  mergeProjectSchemeLayout,
  Permission,
  PROJECT_SCHEME_LIMITS,
  projectSchemeStructureKey,
  type ProjectSchemeDocument,
  ui,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import { Skeleton } from '@nodus/ui/components/skeleton';

import { useNodeKinds } from '../../../../shared/api/node-kinds.js';
import { useAliveProcessTypes } from '../../../../shared/api/process-types-api.js';
import { useAuthStore } from '../../../../shared/auth-store.js';
import {
  saveProjectInstanceSchemeLayout,
  useProjectInstanceScheme,
  useUpdateProjectInstanceScheme,
} from '../../api/project-scheme.js';
import { ProjectSchemeEditor } from './project-scheme-editor.js';
import {
  patchProjectInstanceSchemeInCache,
  useSchemeLayoutAutosave,
} from './use-scheme-layout-autosave.js';

/**
 * Большое окно редактора схемы идущего проекта (#38 п.15):
 * открывается по клику на поле «Тип проекта» во вкладке «О проекте».
 * Показывает текущую стадию, приглушает пройденные стадии и карточки,
 * при наличии прав (`canEdit`) требует обязательную причину сохранения.
 */
export function ProjectSchemeDialog({
  projectId,
  open,
  onClose,
}: {
  projectId: string;
  open: boolean;
  onClose: () => void;
}) {
  const s = ui.projectScheme.scheme.instanceEditor;
  const queryClient = useQueryClient();
  const schemeQuery = useProjectInstanceScheme(projectId, open);
  const kindsQuery = useNodeKinds();
  const processTypesQuery = useAliveProcessTypes();
  const saveScheme = useUpdateProjectInstanceScheme(projectId);

  const canManageWorkflow =
    useAuthStore((st) => st.user?.permissions)?.includes(Permission.WORKFLOW_MANAGE) ?? false;
  const data = schemeQuery.data;
  const serverKey = useMemo(
    () => (data ? `${data.projectId}:${JSON.stringify(data.scheme)}` : ''),
    [data],
  );
  const [draft, setDraft] = useState<ProjectSchemeDocument | null>(null);
  const [savedBaseline, setSavedBaseline] = useState<ProjectSchemeDocument | null>(null);
  const [syncedKey, setSyncedKey] = useState('');
  const [hasExternalConflict, setHasExternalConflict] = useState(false);
  const [reason, setReason] = useState('');
  const [errorCount, setErrorCount] = useState(0);
  const submittingRef = useRef(false);

  if (data && serverKey !== syncedKey) {
    const sameProject = syncedKey.startsWith(`${data.projectId}:`);
    const structUntouched =
      sameProject &&
      draft !== null &&
      savedBaseline !== null &&
      projectSchemeStructureKey(draft) === projectSchemeStructureKey(savedBaseline);
    setSyncedKey(serverKey);
    if (!sameProject || !draft) {
      setSavedBaseline(data.scheme);
      setDraft(data.scheme);
      setReason('');
      setHasExternalConflict(false);
    } else if (structUntouched) {
      const pendingPatch = extractProjectSchemeLayoutPatch(draft, savedBaseline!);
      setSavedBaseline(data.scheme);
      setHasExternalConflict(false);
      setDraft(pendingPatch ? mergeProjectSchemeLayout(data.scheme, pendingPatch) : data.scheme);
    } else {
      // Не сдвигаем `savedBaseline` молча поверх несохранённых структурных правок — показываем баннер конфликта.
      setHasExternalConflict(true);
    }
  }

  const activeScheme = draft ?? data?.scheme ?? null;
  const baseline = savedBaseline ?? data?.scheme ?? null;
  const dirty = Boolean(
    data &&
    activeScheme &&
    baseline &&
    projectSchemeStructureKey(activeScheme) !== projectSchemeStructureKey(baseline),
  );
  const saveLayout = useCallback(
    (patch: Parameters<typeof saveProjectInstanceSchemeLayout>[1], signal?: AbortSignal) =>
      saveProjectInstanceSchemeLayout(projectId, patch, signal),
    [projectId],
  );
  const handleLayoutSaved = useCallback(
    (nextScheme: ProjectSchemeDocument) => {
      setSavedBaseline(nextScheme);
      setSyncedKey(`${projectId}:${JSON.stringify(nextScheme)}`);
      patchProjectInstanceSchemeInCache(queryClient, projectId, nextScheme);
    },
    [queryClient, projectId],
  );
  const { cancelPending: cancelPendingLayout } = useSchemeLayoutAutosave({
    scopeKey: `project:${projectId}`,
    enabled: Boolean(
      open && data?.canEdit && !dirty && !saveScheme.isPending && !hasExternalConflict,
    ),
    draft: activeScheme,
    baseline,
    save: saveLayout,
    onSaved: handleLayoutSaved,
  });

  const reasonValid = reason.trim().length >= PROJECT_SCHEME_LIMITS.reasonMin;
  const canSave = Boolean(
    data?.canEdit &&
    activeScheme &&
    dirty &&
    errorCount === 0 &&
    reasonValid &&
    !saveScheme.isPending,
  );

  /** Сохраняет изменения схемы этого проекта с указанной причиной и проверкой `baseVersion`. */
  function handleSave() {
    if (!canSave || !activeScheme || !data || submittingRef.current) return;
    cancelPendingLayout();
    submittingRef.current = true;
    saveScheme.mutate(
      {
        reason: reason.trim(),
        scheme: activeScheme,
        baseVersion: data.workflow.version,
      },
      {
        onSuccess: (updated) => {
          setDraft(updated.scheme);
          setSavedBaseline(updated.scheme);
          setSyncedKey(`${updated.projectId}:${JSON.stringify(updated.scheme)}`);
          setHasExternalConflict(false);
          setReason('');
        },
        onSettled: () => {
          submittingRef.current = false;
        },
      },
    );
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !saveScheme.isPending && onClose()}>
      <DialogContent
        showCloseButton={false}
        onInteractOutside={(e) => e.preventDefault()}
        className="flex h-[88dvh] w-[96vw] max-w-[1360px] flex-col gap-0 overflow-hidden p-0 sm:max-w-[1360px]"
      >
        <DialogHeader className="flex-row items-center justify-between gap-3 space-y-0 border-b border-border px-5 py-3.5">
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <DialogTitle className="truncate text-base font-semibold">
                {data ? `${s.title} · ${data.projectName}` : s.title}
              </DialogTitle>
              {data ? (
                <span className="shrink-0 rounded border border-border bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground">
                  {data.typeName}
                </span>
              ) : null}
            </div>
            <DialogDescription className="text-xs text-muted-foreground">
              {data?.canEdit ? s.subtitle : s.readOnlyHint}
            </DialogDescription>
          </div>

          <div className="flex shrink-0 items-center gap-3">
            <span className="hidden items-center gap-1.5 text-xs text-muted-foreground md:inline-flex">
              <span className="size-2 rounded-full bg-primary" aria-hidden />
              <span>{s.currentLegend}</span>
            </span>
            <span className="hidden items-center gap-1.5 text-xs text-muted-foreground md:inline-flex">
              <span className="size-2 rounded-full bg-muted-foreground/40" aria-hidden />
              <span>{s.passedLegend}</span>
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={ui.common.close}
              onClick={onClose}
              disabled={saveScheme.isPending}
            >
              <X className="size-4" strokeWidth={1.75} />
            </Button>
          </div>
        </DialogHeader>

        {hasExternalConflict && data ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-warning/40 bg-warning/10 px-5 py-2 text-xs text-foreground">
            <span>{s.conflictBanner}</span>
            <div className="flex shrink-0 items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  cancelPendingLayout();
                  setDraft(data.scheme);
                  setSavedBaseline(data.scheme);
                  setSyncedKey(serverKey);
                  setHasExternalConflict(false);
                }}
              >
                {s.conflictReload}
              </Button>
              <Button type="button" variant="ghost" onClick={() => setHasExternalConflict(false)}>
                {s.conflictOverwrite}
              </Button>
            </div>
          </div>
        ) : null}

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {schemeQuery.isError ? (
            <div className="flex flex-1 items-center justify-center p-6 text-sm text-danger">
              {ui.common.loadError}
            </div>
          ) : schemeQuery.isLoading || !data || !activeScheme ? (
            <div className="flex flex-1 flex-col gap-3 p-6">
              <Skeleton className="h-10 w-72" />
              <Skeleton className="flex-1 rounded-xl" />
            </div>
          ) : (
            <ProjectSchemeEditor
              fitKey={`instance-scheme:${data.projectId}`}
              projectTypeId={data.typeId}
              workflow={data.workflow.document}
              folderTree={data.folderTree}
              scheme={activeScheme}
              nodeKinds={kindsQuery.data ?? []}
              processTypes={processTypesQuery.data ?? []}
              roles={data.roles}
              readOnly={!data.canEdit}
              canManageWorkflow={canManageWorkflow}
              dirty={dirty}
              saving={saveScheme.isPending}
              currentStageId={data.currentStageId}
              passedStageIds={data.passedStageIds}
              completedCardIds={data.completedCardIds}
              firedCardIds={data.firedCardIds}
              firedEdgeIds={data.firedEdgeIds}
              onChange={setDraft}
              onErrorCountChange={setErrorCount}
              showSaveButton={false}
            />
          )}
        </div>

        <div className="flex h-16 shrink-0 items-center justify-between gap-3 border-t border-border bg-card px-5">
          {data?.canEdit ? (
            <>
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <label
                  htmlFor="project-scheme-reason"
                  className="shrink-0 text-xs font-medium text-muted-foreground"
                >
                  {s.reasonLabel}
                </label>
                <Input
                  id="project-scheme-reason"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={s.reasonPlaceholder}
                  disabled={saveScheme.isPending}
                  maxLength={PROJECT_SCHEME_LIMITS.reasonMax}
                  className="max-w-xl"
                />
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={onClose}
                  disabled={saveScheme.isPending}
                >
                  {ui.common.close}
                </Button>
                <Button type="button" disabled={!canSave} onClick={handleSave}>
                  {s.saveButton}
                </Button>
              </div>
            </>
          ) : (
            <>
              <span className="text-xs text-muted-foreground">{s.readOnlyHint}</span>
              <Button type="button" variant="ghost" onClick={onClose}>
                {ui.common.close}
              </Button>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
