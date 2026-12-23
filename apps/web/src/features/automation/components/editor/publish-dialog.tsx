import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  ProcessCategory,
  PublishWorkflowResult,
  WorkflowDetail,
  WorkflowDraftDocument,
  WorkflowProblem,
} from '@nodus/contracts';
import { ErrorCode, errorMessages, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@nodus/ui/components/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { ApiError } from '../../../../shared/api-client.js';
import { useProjectTypes } from '../../../../shared/api/projects-list.js';
import { useProcessTypes, type usePublishWorkflow } from '../../api/automation-api.js';
import { flushLayoutAutosave } from '../../model/use-layout-autosave.js';
import { PublishAffected } from './publish-affected.js';
import {
  defaultTargetOf,
  migrationGaps,
  migrationRequiredIds,
  publishSummary,
} from './publish-summary.js';
import { PublishWarnings } from './publish-warnings.js';

export { publishSummary };

/**
 * Диалог публикации — сводка изменений; для каждого удаляемого статуса с
 * задачами — обязательный выбор «куда перенести». Отказы сервера понятны:
 * конфликт версий (409) — «Загрузить свежую версию» (локальные правки
 * сбрасываются); задачи появились в удаляемых статусах (422) — выбор
 * переноса для них; проблемы схемы (422) — список; прочее — текст ошибки.
 */
export function PublishDialog({
  open,
  onClose,
  workflow,
  category: typeCategory,
  baseline,
  document: doc,
  baseVersion,
  problems = [],
  publish,
  onPublished,
  onConflictLoad,
}: {
  open: boolean;
  onClose: () => void;
  workflow: WorkflowDetail;
  /** Категория типа — фолбэк, если у маршрута ещё нет типов (#430). */
  category: ProcessCategory;
  baseline: WorkflowDraftDocument;
  document: WorkflowDraftDocument;
  baseVersion: number;
  /** Live-проверки редактора (#430): warnings не блокируют публикацию. */
  problems?: readonly WorkflowProblem[];
  publish: ReturnType<typeof usePublishWorkflow>;
  onPublished: (result: PublishWorkflowResult) => void;
  /** 409: загрузить свежую версию (локальные правки сбрасываются). */
  onConflictLoad: () => void;
}) {
  // Счётчики и обязательные к переносу стадии, присланные сервером в отказе, переживают повторную попытку.
  const [serverCounts, setServerCounts] = useState<Record<string, number>>({});
  const [serverRequiredIds, setServerRequiredIds] = useState<string[]>([]);
  const countOf = (stageId: string) =>
    serverCounts[stageId] ?? workflow.stageEntityCounts[stageId] ?? 0;
  const { data: types = [] } = useProcessTypes('include');
  const { data: projectTypes = [] } = useProjectTypes(true);
  const affectedTypes =
    typeCategory === 'project'
      ? projectTypes
          .filter((t) => t.archivedAt === null && t.workflowId === workflow.id)
          .map((t) => ({ id: t.id, name: t.name, category: 'project' as const }))
      : types.filter((t) => t.archivedAt === null && workflow.typeIds.includes(t.id));
  const category = affectedTypes[0]?.category ?? typeCategory;
  const inFlightStageIds = new Set([...baseline.stages, ...doc.stages].map((s) => s.id));
  const inFlight = [...inFlightStageIds].reduce((sum, id) => {
    const stage = doc.stages.find((s) => s.id === id) ?? baseline.stages.find((s) => s.id === id);
    return stage?.systemState === 'closed' ? sum : sum + countOf(id);
  }, 0);
  const liveWarnings = problems.filter((p) => p.severity === 'warning');
  const removed = baseline.stages.filter((s) => !doc.stages.some((n) => n.id === s.id));
  const requiredSet = new Set(serverRequiredIds);
  const removedWithTasks = removed.filter(
    (s) =>
      countOf(s.id) > 0 ||
      requiredSet.has(s.id) ||
      workflow.requireAllRemovedStageMigrations === true,
  );
  const restates = baseline.stages
    .map((before) => ({
      before,
      after: doc.stages.find((n) => n.id === before.id),
      count: workflow.stageEntityCounts[before.id] ?? 0,
    }))
    .filter(
      (row) => row.after && row.after.systemState !== row.before.systemState && row.count > 0,
    );

  const [targets, setTargets] = useState<Record<string, string>>({});
  const migrations = useMemo(
    () =>
      removedWithTasks.map((s) => ({
        fromStageId: s.id,
        toStageId: targets[s.id] ?? defaultTargetOf(baseline, doc, s.id),
      })),
    [removedWithTasks, targets, baseline, doc],
  );

  const error = publish.error instanceof ApiError ? publish.error : null;
  const conflict = error?.code === ErrorCode.WORKFLOW_VERSION_CONFLICT;
  const serverProblems =
    error?.code === ErrorCode.WORKFLOW_INVALID
      ? ((error.details?.problems ?? []) as WorkflowProblem[])
      : [];
  const otherError =
    publish.isError &&
    !conflict &&
    !(error?.code === ErrorCode.WORKFLOW_INVALID && serverProblems.length > 0) &&
    error?.code !== ErrorCode.WORKFLOW_MIGRATION_REQUIRED;

  // Сначала — несохранённая расстановка (места стоящих элементов сервер
  // берёт из сохранённой раскладки), затем публикация структуры.
  const [flushing, setFlushing] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const busy = flushing || publish.isPending;
  const handleClose = () => {
    if (!busy) onClose();
  };

  const submit = async () => {
    if (busy) return;
    setFlushing(true);
    try {
      await flushLayoutAutosave(workflow.id);
    } finally {
      if (mountedRef.current) setFlushing(false);
    }
    if (!mountedRef.current) return;
    publish.mutate(
      { baseVersion, document: doc, migrations },
      {
        onSuccess: (result) => {
          onPublished(result);
          onClose();
        },
        onError: (failure) => {
          const gaps = migrationGaps(failure);
          const reqIds = migrationRequiredIds(failure);
          if (Object.keys(gaps).length > 0) setServerCounts((prev) => ({ ...prev, ...gaps }));
          if (reqIds.length > 0) {
            setServerRequiredIds((prev) => [...new Set([...prev, ...reqIds])]);
          }
        },
      },
    );
  };

  if (conflict) {
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{ui.automation.conflictTitle}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">{errorMessages.WORKFLOW_VERSION_CONFLICT}</p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>
              {ui.automation.conflictCancel}
            </Button>
            <Button onClick={onConflictLoad}>{ui.automation.conflictLoad}</Button>
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && handleClose()}>
      <DialogContent
        className="sm:max-w-lg"
        onInteractOutside={(e) => e.preventDefault()}
        onEscapeKeyDown={(e) => {
          if (busy) e.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{ui.automation.publishTitle}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">{publishSummary(baseline, doc)}</p>

        <PublishAffected
          typeNames={affectedTypes.map((t) => t.name)}
          inFlight={inFlight}
          category={category}
        />

        {liveWarnings.length > 0 ? (
          <PublishWarnings problems={liveWarnings} document={doc} />
        ) : null}

        {Object.keys(serverCounts).length > 0 || serverRequiredIds.length > 0 ? (
          <p role="alert" className="text-sm text-warning">
            {ui.automation.publishMigrationsAppeared}
          </p>
        ) : null}

        {removedWithTasks.length > 0 ? (
          <div className="flex flex-col gap-2">
            {removedWithTasks.map((stage) => (
              <div key={stage.id} className="flex min-w-0 flex-col gap-1">
                <span className="text-sm">
                  {stage.name} — {countOf(stage.id)} {ui.automation.publishMigrateTo}:
                </span>
                <Select
                  value={targets[stage.id] ?? defaultTargetOf(baseline, doc, stage.id)}
                  onValueChange={(value) => setTargets((prev) => ({ ...prev, [stage.id]: value }))}
                >
                  <SelectTrigger
                    className="w-full"
                    aria-label={`${stage.name} — ${ui.automation.publishMigrateTo}`}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper" className="nokey">
                    {doc.stages.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.name}
                        <span className="ml-2 text-xs text-muted-foreground">
                          {ui.automation.bands[s.systemState]}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ))}
          </div>
        ) : null}

        {restates.length > 0 ? (
          <div className="flex flex-col gap-1">
            {restates.map((row) => (
              <p key={row.before.id} className="text-xs text-muted-foreground">
                {row.count} · {row.before.name}: {ui.automation.bands[row.before.systemState]} →{' '}
                {ui.automation.bands[row.after!.systemState]} — {ui.automation.publishRestateNote}
              </p>
            ))}
          </div>
        ) : null}

        {serverProblems.length > 0 ? (
          <div role="alert" className="flex flex-col gap-1 text-sm text-danger">
            <span>{ui.automation.publishServerProblems}</span>
            <ul className="flex flex-col gap-0.5 pl-4">
              {serverProblems.map((problem, index) => (
                <li key={`${problem.code}-${index}`} className="list-disc">
                  {ui.automation.problems[problem.code]}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {otherError ? (
          <div role="alert" className="flex flex-col gap-1 text-sm text-danger">
            <p>{error ? errorMessages[error.code as ErrorCode] : ui.common.saveError}</p>
            {error?.code === ErrorCode.CONFLICT && Array.isArray(error.details?.tasks) ? (
              <ul className="list-disc pl-5">
                <li className="list-none text-muted-foreground">{ui.automation.pressHeldTasks}:</li>
                {(error.details.tasks as { number: number; title: string }[]).map((task) => (
                  <li key={`${task.number}-${task.title}`}>
                    {ui.tasks.press.taskNumberPrefix}
                    {task.number} · {task.title}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        <div className="flex justify-end gap-2">
          <Button variant="ghost" disabled={busy} onClick={handleClose}>
            {ui.common.cancel}
          </Button>
          <Button disabled={busy} onClick={() => void submit()}>
            {ui.automation.publish}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
