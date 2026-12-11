import { lazy, Suspense, useState } from 'react';
import { Check, ChevronDown, Lock, Workflow } from 'lucide-react';
import type { TaskDetail } from '@nodus/contracts';
import { splitTransitionBlockers, ui } from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@nodus/ui/components/tooltip';
import { cn } from '@nodus/ui/lib/utils';

import { stageTone } from '../../../shared/ui/board/stage-tone.js';
import { gateReasonsText, useWorkflowTransitions } from '../api/transitions-api.js';
import { useTransitionRunner } from './task-transition-dialog.js';

/** PERF-15: ленивая подгрузка диалога «Схема маршрута», чтобы `@xyflow/react`
 *  не попадал в стартовый бандл карточки задачи. */
const LazyRouteViewDialog = lazy(() =>
  import('../../../shared/workflow/route-view-dialog.js').then((m) => ({
    default: m.RouteViewDialog,
  })),
);

const valueChip =
  'inline-flex h-6 max-w-full cursor-pointer items-center gap-1.5 rounded border px-1.5 font-mono text-label font-medium tracking-[0.08em] transition-colors hover:brightness-125 data-[state=open]:brightness-125';

/** Поле «Стадия» (глобальная ось): чип текущей стадии + список стадий,
 *  в которые ведут доступные переходы маршрута; последним пунктом —
 *  «Схема маршрута…» (#378, единый замочек и Tooltip внешних блокеров #1441). */
export function TaskStageField({
  task,
  onOpenSubtask,
}: {
  task: TaskDetail;
  onOpenSubtask?: (id: string) => void;
}) {
  const { data: transitions } = useWorkflowTransitions(task.id);
  const runner = useTransitionRunner(task, onOpenSubtask);
  const [routeOpen, setRouteOpen] = useState(false);
  const tone = stageTone[task.stage.color];
  const activePressId = task.press && !task.press.completed ? task.press.transitionId : null;
  const shown = transitions?.filter((t) => t.id !== activePressId);

  return (
    <>
      {runner.dialog}
      {routeOpen ? (
        <Suspense fallback={null}>
          <LazyRouteViewDialog
            open={routeOpen}
            onClose={() => setRouteOpen(false)}
            task={task}
            transitions={transitions}
          />
        </Suspense>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger aria-label={ui.tasks.fieldStage} className={cn(valueChip, tone.chip)}>
          <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', tone.dot)} />
          <span className="truncate">{task.stage.name}</span>
          <ChevronDown className="size-3 shrink-0 opacity-70" strokeWidth={1.75} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-56">
          <DropdownMenuItem disabled>
            <span aria-hidden className={cn('size-2 shrink-0 rounded-full', tone.dot)} />
            <span className="truncate">{task.stage.name}</span>
            <Check className="ml-auto size-3.5 shrink-0 text-port" strokeWidth={2} />
          </DropdownMenuItem>
          {shown?.map((t) => {
            const color = t.toStageColor;
            const { external } = splitTransitionBlockers(t.blockedBy, task.access);
            const blocked = external.length > 0;
            const blockedText = blocked
              ? `${ui.tasks.processBlockedMissing} ${gateReasonsText(external)}`
              : null;
            const row = (
              <div className="flex w-full min-w-0 items-center gap-2">
                {blocked ? (
                  <Lock className="size-[0.8rem] shrink-0 text-muted-foreground" strokeWidth={2} />
                ) : (
                  <span
                    aria-hidden
                    className={cn('size-2 shrink-0 rounded-full', stageTone[color].dot)}
                  />
                )}
                <span className="truncate">{t.toStageName}</span>
              </div>
            );
            return (
              <DropdownMenuItem
                key={t.id}
                data-blocked={blocked || undefined}
                className={cn(blocked && 'text-muted-foreground')}
                onSelect={() => runner.run(t)}
              >
                {blockedText ? (
                  <TooltipProvider>
                    <Tooltip>
                      <TooltipTrigger asChild>{row}</TooltipTrigger>
                      <TooltipContent side="right" sideOffset={10}>
                        {blockedText}
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                ) : (
                  row
                )}
              </DropdownMenuItem>
            );
          })}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setRouteOpen(true)}>
            <Workflow className="size-3.5" />
            {ui.tasks.processRouteView}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
