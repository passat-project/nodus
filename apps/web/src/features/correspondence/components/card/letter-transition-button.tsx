import { Loader2, Lock } from 'lucide-react';
import type { TransitionBlockReason, WorkflowTransition } from '@nodus/contracts';
import { splitTransitionBlockers, ui } from '@nodus/contracts';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@nodus/ui/components/tooltip';
import { cn } from '@nodus/ui/lib/utils';

import { gateReasonsText } from '../../../../shared/tasks/transition-error.js';
import { letterTransitionIcon } from './letter-action-modals.js';

/** Права окна письма (#463, #1453): поля окна правит нажавший кнопку пользователь. */
export const LETTER_WINDOW_ACCESS = {
  canEdit: true,
  canLogTime: false,
  canCheck: false,
} as const;

/** Внешние блокеры перехода/действия письма (всё, что нельзя закрыть вводом в окне, #1453). */
export function letterExternalBlockers(
  blockedBy: readonly TransitionBlockReason[] | undefined,
): TransitionBlockReason[] {
  return splitTransitionBlockers(blockedBy ?? [], LETTER_WINDOW_ACCESS).external;
}

/**
 * Кнопка перехода нижнего бара карточки письма (#1453):
 * вводные гейты (поля) не затемняют кнопку и не вешают замок;
 * внешний блокер рисует спокойную кнопку с `<Lock />` слева и `<Tooltip>` сверху.
 */
export function LetterTransitionButton({
  transition,
  main,
  running,
  isMobile,
  autoFitWidth,
  baseClassName,
  onClick,
}: {
  transition: WorkflowTransition;
  main: boolean;
  running: boolean;
  isMobile: boolean;
  autoFitWidth: boolean;
  baseClassName: string;
  onClick: () => void;
}) {
  const external = letterExternalBlockers(transition.blockedBy);
  const blocked = external.length > 0;
  const tooltipText = blocked
    ? `${ui.tasks.processBlockedMissing} ${gateReasonsText(external)}`
    : null;
  const Icon = running ? Loader2 : blocked ? Lock : letterTransitionIcon(transition);

  const buttonEl = (
    <button
      type="button"
      data-blocked={blocked || undefined}
      aria-busy={running || undefined}
      aria-label={transition.name}
      title={tooltipText ? undefined : `${transition.name}: ${transition.toStageName}`}
      onClick={onClick}
      className={cn(
        baseClassName,
        blocked
          ? cn(
              'min-w-0 border border-border/80 bg-muted/40 text-muted-foreground hover:bg-muted/70 hover:text-foreground',
              main && isMobile && 'h-11 flex-1 justify-center rounded-xl',
              !main && !autoFitWidth && '@max-[580px]:hidden',
            )
          : main
            ? cn(
                'min-w-0 bg-primary text-primary-foreground hover:bg-primary-hover',
                isMobile && 'h-11 flex-1 justify-center rounded-xl',
              )
            : cn(
                'min-w-0 shrink text-muted-foreground hover:bg-accent hover:text-foreground',
                !autoFitWidth && '@max-[580px]:hidden',
              ),
      )}
    >
      <Icon
        data-slot-lock={blocked && !running ? '' : undefined}
        className={cn('size-4 shrink-0', running && 'animate-spin')}
        strokeWidth={1.75}
      />
      <span className={cn('min-w-0 truncate', !isMobile && 'max-w-56')}>{transition.name}</span>
    </button>
  );

  if (!tooltipText) return buttonEl;
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>{buttonEl}</TooltipTrigger>
        <TooltipContent side="top" sideOffset={6}>
          {tooltipText}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
