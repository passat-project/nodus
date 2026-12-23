import { Loader2, Lock } from 'lucide-react';
import { DropdownMenuItem } from '@nodus/ui/components/dropdown-menu';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@nodus/ui/components/tooltip';
import { cn } from '@nodus/ui/lib/utils';

import type { ProcessSlotItem } from './process-button-slot.js';

/** Строка списка слота: высота совпадает с кнопкой панели (h-9 с учётом 2px рамки поповера, #1360). */
export function ProcessSlotRow({ item }: { item: ProcessSlotItem }) {
  const reasons = item.blocked && item.blockedText ? item.blockedText : null;
  const content = (
    <div className="flex w-full min-w-0 items-center gap-2">
      {item.running ? (
        <Loader2
          className="size-4 shrink-0 animate-spin text-muted-foreground"
          strokeWidth={1.75}
        />
      ) : item.blocked ? (
        <Lock
          data-slot-row-lock=""
          className="size-4 shrink-0 text-muted-foreground"
          strokeWidth={1.75}
        />
      ) : (
        item.icon
      )}
      <span className={cn('min-w-0 shrink-0 truncate', item.blocked && 'text-muted-foreground')}>
        {item.name}
      </span>
      {reasons ? (
        <span className="ml-auto flex min-w-0 items-center pl-2">
          <span className="truncate text-xs text-muted-foreground">{reasons}</span>
        </span>
      ) : null}
    </div>
  );
  return (
    <DropdownMenuItem
      disabled={Boolean(item.running)}
      data-blocked={item.blocked || undefined}
      data-slot-row-id={item.id}
      className="h-auto min-h-[calc(2.25rem-2px)] w-full cursor-pointer items-center gap-2 rounded-none px-3 py-1.5 text-sm font-medium transition-colors"
      title={reasons ? undefined : (item.title ?? item.name)}
      onSelect={() => {
        if (!item.running) item.onSelect();
      }}
      onMouseEnter={() => item.onHoverChange?.(true)}
      onMouseLeave={() => item.onHoverChange?.(false)}
      onFocus={() => item.onHoverChange?.(true)}
      onBlur={() => item.onHoverChange?.(false)}
    >
      {reasons ? (
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>{content}</TooltipTrigger>
            <TooltipContent side="right" sideOffset={10}>
              {reasons}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      ) : (
        content
      )}
    </DropdownMenuItem>
  );
}
