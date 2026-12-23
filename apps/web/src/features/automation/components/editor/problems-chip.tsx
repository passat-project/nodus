import type { WorkflowProblem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';
import { CircleAlert } from 'lucide-react';

import type { RouteEditorOverlayProblem } from './route-editor-overlay.types.js';

/** Чип проблем схемы (строка инструментов): красный/жёлтый, клик — список
 *  в поповере; пункт списка выделяет статус, кнопку или элемент схемы на холсте. */
export function ProblemsChip({
  problems,
  extraProblems = [],
  onProblemClick,
}: {
  problems: readonly WorkflowProblem[];
  /** Дополнительные проблемы подключённого слоя схемы проекта (ADR-0065 п. 4). */
  extraProblems?: readonly RouteEditorOverlayProblem[];
  onProblemClick: (problem: WorkflowProblem) => void;
}) {
  const total = problems.length + extraProblems.length;
  const errors =
    problems.filter((p) => p.severity === 'error').length +
    extraProblems.filter((p) => p.severity === 'error').length;
  const label = `${ui.automation.problemsChip} · ${total}`;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          className={cn(
            // В баре уже 1120px (ниже полной ступени инструментов) подпись уходит
            // первой, уже 680px — счётчик: приоритет у вкладок, инструментов
            // и действий бара. Чип не прячется целиком: иначе заблокированная
            // «Опубликовать» остаётся без объяснения (счётчик и имя — в
            // title/aria-label). Порог счётчика 680, а не 800: на рабочей
            // ширине владельца (1536 → рама 766px, с постоянным чипом)
            // счётчик «1» должен читаться, и место под него есть — знаки
            // инструментов бара занимают меньше подписей.
            'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors @max-[800px]:px-1',
            errors > 0
              ? 'border-danger/40 bg-danger-soft/60 text-danger'
              : 'border-warning/40 bg-warning-soft/60 text-warning',
          )}
        >
          <CircleAlert className="size-3.5" strokeWidth={1.75} />
          <span className="@max-[1120px]:hidden">
            {ui.automation.problemsChip} · {total}
          </span>
          <span className="inline @min-[1120px]:hidden @max-[680px]:hidden">{total}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="nokey max-h-[min(18rem,var(--radix-popover-content-available-height))] w-80 overflow-y-auto rounded-[14px] p-1.5"
      >
        {problems.map((problem, index) => (
          <button
            key={`${problem.code}-${problem.branchId ?? problem.actionId ?? problem.stageId ?? problem.transitionId ?? index}`}
            type="button"
            onClick={() => onProblemClick(problem)}
            className="flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent/60"
          >
            <span
              aria-hidden
              className={cn(
                'mt-1.5 size-1.5 shrink-0 rounded-full',
                problem.severity === 'error' ? 'bg-danger' : 'bg-warning',
              )}
            />
            <span className="min-w-0 flex-1">{ui.automation.problems[problem.code]}</span>
          </button>
        ))}
        {extraProblems.map((problem) => (
          <button
            key={problem.id}
            type="button"
            onClick={problem.onSelect}
            className="flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent/60"
          >
            <span
              aria-hidden
              className={cn(
                'mt-1.5 size-1.5 shrink-0 rounded-full',
                problem.severity === 'error' ? 'bg-danger' : 'bg-warning',
              )}
            />
            <span className="min-w-0 flex-1">{problem.message}</span>
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}
