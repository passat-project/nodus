import { useMemo, useState } from 'react';
import type { ProcessType, TaskDetail, WorkflowDetail } from '@nodus/contracts';
import { typeViewerOf, ui } from '@nodus/contracts';

type WorkflowDocStage = WorkflowDetail['document']['stages'][number];
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@nodus/ui/components/dialog';
import { Button } from '@nodus/ui/components/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { cn } from '@nodus/ui/lib/utils';

import {
  useAliveProcessTypes,
  useChangeProcessType,
} from '../../../shared/api/process-types-api.js';
import { useWorkflowDetail } from '../../../shared/workflow/workflow-api.js';
import { ProcessTypeGlyph } from '../../../shared/workflow/process-type-icon.js';

/**
 * Вычисляет множество стадий маршрута, на которых «результат выдан» —
 * клиентское зеркало серверного `buildStageFlagIndex` (#557, #1916):
 * отметка `resultIssued` и все последующие по `sortOrder` (кроме cancelled/rejected),
 * либо закрытые со статусом `success`, если отметок нет.
 */
export function issuedStageIdsOf(stages: readonly WorkflowDocStage[]): Set<string> {
  const ordered = [...stages].sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
  const issuedIds = new Set<string>();
  const hasMarked = ordered.some((s) => s.resultIssued);
  if (!hasMarked) {
    for (const s of ordered) {
      if (s.systemState === 'closed' && s.outcome === 'success') {
        issuedIds.add(s.id);
      }
    }
    return issuedIds;
  }
  let issued = false;
  for (const s of ordered) {
    if (s.resultIssued) issued = true;
    if (issued && s.outcome !== 'cancelled' && s.outcome !== 'rejected') {
      issuedIds.add(s.id);
    }
  }
  return issuedIds;
}

/**
 * Допустимые целевые стадии при смене типа задачи (#1916):
 * только открытые невыданные стадии (зеркало серверного `assertOpenNonIssuedTargetStage`, иначе 422).
 */
export function filterSelectableChangeTypeStages(
  stages: readonly WorkflowDocStage[],
): WorkflowDocStage[] {
  const issuedIds = issuedStageIdsOf(stages);
  return stages.filter(
    (s) => s.systemState !== 'closed' && !s.resultIssued && !issuedIds.has(s.id),
  );
}

/**
 * Смена типа задачи (#378, #1916): список доступных типов (значок, название,
 * описание); если текущего статуса нет среди допустимых стадий нового маршрута —
 * выбор открытой невыданной стадии (дефолт: первая того же этапа, иначе начальная).
 */
export function TaskChangeTypeDialog({ task, onClose }: { task: TaskDetail; onClose: () => void }) {
  const { data: types } = useAliveProcessTypes();
  const change = useChangeProcessType(task.id);
  const [typeId, setTypeId] = useState<string | null>(null);
  const selected = useMemo(
    () => (typeId ? (types ?? []).find((t) => t.id === typeId) : undefined),
    [types, typeId],
  );
  const workflow = useWorkflowDetail(selected?.workflowId ?? null);
  const selectableStages = useMemo(
    () => filterSelectableChangeTypeStages(workflow.data?.document.stages ?? []),
    [workflow.data?.document.stages],
  );
  const stageMissing =
    selected !== undefined && !selectableStages.some((s) => s.id === task.stage.id);
  const defaultStage =
    selectableStages.find((s) => s.systemState === task.stage.systemState) ??
    selectableStages.find((s) => s.isInitial) ??
    selectableStages[0];
  const [stageId, setStageId] = useState<string | null>(null);
  const effectiveStageId =
    stageId && selectableStages.some((s) => s.id === stageId)
      ? stageId
      : (defaultStage?.id ?? null);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{ui.tasks.changeTypeTitle}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-1">
          {(types ?? [])
            // Сменить тип можно только на тот, который сотруднику разрешено
            // создавать (#432, Р6); сервер всё равно ответит 403.
            .filter((t) => t.id !== task.type.id && typeViewerOf(t).canCreate)
            .map((type: ProcessType) => (
              <button
                key={type.id}
                type="button"
                aria-pressed={typeId === type.id}
                onClick={() => {
                  setTypeId(type.id);
                  setStageId(null);
                }}
                className={cn(
                  'flex items-start gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors',
                  typeId === type.id ? 'border-ring bg-accent' : 'border-border hover:border-input',
                )}
              >
                <ProcessTypeGlyph
                  icon={type.icon}
                  className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                />
                <span className="flex min-w-0 flex-col">
                  <span className="text-sm">{type.name}</span>
                  {type.description ? (
                    <span className="text-xs text-muted-foreground">{type.description}</span>
                  ) : null}
                </span>
              </button>
            ))}
        </div>
        {stageMissing && selectableStages.length > 0 ? (
          <label className="flex flex-col gap-1.5">
            <span className="text-label text-muted-foreground">{ui.tasks.changeTypeStage}</span>
            <Select value={effectiveStageId ?? ''} onValueChange={setStageId}>
              <SelectTrigger className="w-full min-w-0" aria-label={ui.tasks.changeTypeStage}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {selectableStages.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {ui.common.cancel}
          </Button>
          <Button
            disabled={
              change.isPending ||
              !selected ||
              workflow.isLoading ||
              (stageMissing && !effectiveStageId)
            }
            onClick={() =>
              selected &&
              change.mutate(
                stageMissing && effectiveStageId
                  ? { typeId: selected.id, stageId: effectiveStageId }
                  : { typeId: selected.id },
                { onSuccess: onClose },
              )
            }
          >
            {ui.tasks.changeTypeSubmit}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
