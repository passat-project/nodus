import { Check, ExternalLink, X } from 'lucide-react';
import type { TransitionBlockReason } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { overflowText } from '../../tasks/transition-error.js';
import {
  gateDetailText,
  MissingFields,
  OpenSubtasksList,
  RecordRefsList,
  type GateDetailsHost,
} from './gate-details.js';
import { extraUnvalidatedBlockers } from './override-confirm-dialog.js';
import type { WindowConditionLine } from './window-conditions.js';

/**
 * Живой список внешних условий кнопки в окне (#380, #1441): показывает только
 * условия, которые нельзя закрыть вводом в форме выше (`!line.fixable` —
 * подзадачи, чек-лист, связанные записи, формулы, либо поля без права правки).
 * Обязательные поля самой формы отмечены `*` и не дублируются ошибками внизу.
 */
export function ConditionsList({
  lines,
  reasons = [],
  gate,
  onOpenChecklist,
  onOpenSubtasks,
}: {
  lines: readonly WindowConditionLine[];
  reasons?: readonly TransitionBlockReason[];
  gate?: GateDetailsHost;
  onOpenChecklist?: () => void;
  onOpenSubtasks?: () => void;
}) {
  const externalLines = lines.filter((line) => !line.fixable);
  const extraBlockers = extraUnvalidatedBlockers(reasons);
  if (externalLines.length === 0 && extraBlockers.length === 0) return null;
  return (
    <ul aria-live="polite" className="flex flex-col gap-1">
      {externalLines.map((line, index) => {
        const kind = line.validator.kind;
        const reason = line.reason ?? reasons.find((item) => item.kind === kind);
        const liveDetail =
          !line.ok && kind === 'result_files' && line.attachmentCount !== undefined
            ? `${line.attachmentCount} ${ui.common.of} ${line.validator.min}`
            : reason && !line.ok
              ? gateDetailText(reason, gate?.task)
              : null;
        const subtasks =
          !line.ok && kind === 'no_open_subtasks' && gate ? (
            <OpenSubtasksList
              subtasks={gate.task.subtasks}
              allowReview={
                line.validator.kind === 'no_open_subtasks' ? line.validator.allowReview : undefined
              }
              onOpen={gate.onOpenSubtask}
            />
          ) : null;
        const missingFields = line.missingFields ?? reason?.fields;
        const fields =
          !line.ok && kind === 'fields_required' ? (
            <MissingFields fields={missingFields} definitions={gate?.definitions ?? []} />
          ) : null;
        const records =
          !line.ok && kind === 'records' && reason ? (
            reason.overflow === true ? (
              <p className="text-xs text-muted-foreground">{overflowText()}</p>
            ) : (
              <RecordRefsList
                refs={reason.records ?? []}
                hiddenCount={reason.hiddenCount ?? 0}
                totalCount={reason.totalCount}
              />
            )
          ) : null;
        const action =
          kind === 'checklist_complete' && !line.ok
            ? { label: ui.tasks.window.openChecklist, onClick: onOpenChecklist }
            : kind === 'no_open_subtasks' && !line.ok && !gate
              ? { label: ui.tasks.window.openSubtasks, onClick: onOpenSubtasks }
              : null;
        return (
          <li key={`${kind}:${index}`} className="flex flex-col gap-1">
            <div className="flex items-start gap-1.5 text-xs">
              {line.ok ? (
                <Check className="mt-0.5 size-3.5 shrink-0 text-success" strokeWidth={2} />
              ) : (
                <X className="mt-0.5 size-3.5 shrink-0 text-warning" strokeWidth={2} />
              )}
              <span
                className={cn('min-w-0', line.ok ? 'text-muted-foreground' : 'text-foreground')}
              >
                {/* ✓ — положительная формулировка («Нет незавершённых подзадач»),
                    ✗ — текст отказа из gate.*: та же фраза, что в диалоге
                    блокировки, не читается наоборот (#511). records/formula
                    (#635) не чинятся окном — ✗ показывает подпись настройки. */}
                {line.ok
                  ? ui.tasks.window.conditionLabels[kind]
                  : (reason?.title ?? ui.tasks.gate[kind])}
                {liveDetail ? ` · ${liveDetail}` : ''}
                {action?.onClick ? (
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    className="ml-1 h-auto gap-1 p-0 text-xs"
                    onClick={action.onClick}
                  >
                    {action.label}
                    <ExternalLink className="size-3" strokeWidth={1.75} />
                  </Button>
                ) : null}
              </span>
            </div>
            {subtasks || fields || records ? (
              <div className="ml-5 flex flex-col gap-1">
                {subtasks}
                {fields}
                {records}
              </div>
            ) : null}
          </li>
        );
      })}
      {/* Внешние блокеры без собственного валидатора (`decider_vacant`, `scheme_milestone`, W16-18). */}
      {extraBlockers.map((reason, index) => {
        const detail = gateDetailText(reason, gate?.task);
        return (
          <li key={`extra:${reason.kind}:${index}`} className="flex flex-col gap-1">
            <div className="flex items-start gap-1.5 text-xs">
              <X className="mt-0.5 size-3.5 shrink-0 text-warning" strokeWidth={2} />
              <span className="min-w-0 text-foreground">
                {reason.title ?? ui.tasks.gate[reason.kind]}
                {detail ? ` · ${detail}` : ''}
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
