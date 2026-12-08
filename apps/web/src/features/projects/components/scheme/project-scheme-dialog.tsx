import { useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import {
  Permission,
  PROJECT_SCHEME_LIMITS,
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
  useProjectInstanceScheme,
  useUpdateProjectInstanceScheme,
} from '../../api/project-scheme.js';
import { ProjectSchemeEditor } from './project-scheme-editor.js';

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
  const [syncedKey, setSyncedKey] = useState('');
  const [reason, setReason] = useState('');
  const [errorCount, setErrorCount] = useState(0);
  const submittingRef = useRef(false);

  if (data && serverKey !== syncedKey) {
    setSyncedKey(serverKey);
    setDraft(data.scheme);
    setReason('');
  }

  const activeScheme = draft ?? data?.scheme ?? null;
  const dirty = Boolean(
    data && activeScheme && `${data.projectId}:${JSON.stringify(activeScheme)}` !== serverKey,
  );
  const reasonValid = reason.trim().length >= PROJECT_SCHEME_LIMITS.reasonMin;
  const canSave = Boolean(
    data?.canEdit &&
    activeScheme &&
    dirty &&
    errorCount === 0 &&
    reasonValid &&
    !saveScheme.isPending,
  );

  /** Сохраняет изменения схемы этого проекта с указанной причиной (защита от двойного клика). */
  function handleSave() {
    if (!canSave || !activeScheme || submittingRef.current) return;
    submittingRef.current = true;
    saveScheme.mutate(
      {
        reason: reason.trim(),
        scheme: activeScheme,
      },
      {
        onSuccess: () => {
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
              fitKey={`instance-scheme:${data.projectId}:${data.workflow.version}`}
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
