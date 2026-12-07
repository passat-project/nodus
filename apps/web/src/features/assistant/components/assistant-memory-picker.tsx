import { NotebookPen, X } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';

import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { AdaptiveSheet } from '../../../shared/ui/adaptive-sheet.js';
import { useAssistantMemory, useDeleteAssistantMemory } from '../api/assistant-actions-api.js';

const strings = ui.assistant;

/**
 * Блокнот агента (#900): что ассистент запомнил о сотруднике.
 * На мобильном (`< 768px`) открывается как полноширинная шторка (`AdaptiveSheet`, #1283).
 */
export function AssistantMemoryPicker() {
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const memory = useAssistantMemory(open);
  const remove = useDeleteAssistantMemory();
  const items = memory.data?.items ?? [];
  const limit = memory.data?.limit ?? 50;

  const triggerButton = (
    <Button
      variant="ghost"
      size="icon"
      onClick={isMobile ? () => setOpen(true) : undefined}
      className="size-8 text-muted-foreground hover:bg-accent hover:text-foreground"
      aria-label={strings.memoryTitle}
      title={strings.memoryTitle}
    >
      <NotebookPen className="size-4" strokeWidth={1.75} />
    </Button>
  );

  const listBody = (
    <>
      {!isMobile ? (
        <div className="flex items-center justify-between px-1.5 pt-1 pb-1">
          <span className="text-label font-medium text-foreground">{strings.memoryTitle}</span>
          <span className="font-mono text-badge text-muted-foreground tabular-nums">
            {items.length} {strings.memoryCounter} {limit}
          </span>
        </div>
      ) : null}
      <p className="px-1.5 pb-2 text-badge text-muted-foreground">{strings.memoryHint}</p>
      <div className="flex flex-col gap-1 overflow-y-auto">
        {items.length === 0 ? (
          <span className="px-1.5 py-1.5 text-label text-muted-foreground">
            {strings.memoryEmpty}
          </span>
        ) : (
          items.map((item) => (
            <div
              key={item.id}
              className="group flex items-start gap-2 rounded-lg px-2 py-2 hover:bg-accent"
            >
              <span className="min-w-0 flex-1 text-label leading-snug text-foreground">
                {item.text}
              </span>
              <button
                type="button"
                aria-label={strings.memoryRemove}
                title={strings.memoryRemove}
                onClick={() =>
                  remove.mutate(item.id, {
                    onError: () => toast.error(strings.memoryRemoveError),
                  })
                }
                className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-100 hover:bg-destructive/10 hover:text-destructive md:size-6 md:opacity-0 md:focus-visible:opacity-100 md:group-hover:opacity-100"
              >
                <X className="size-3.5" strokeWidth={1.75} />
              </button>
            </div>
          ))
        )}
      </div>
    </>
  );

  if (isMobile) {
    return (
      <>
        {triggerButton}
        <AdaptiveSheet
          open={open}
          onOpenChange={setOpen}
          title={ui.mobile.sheet.assistantMemoryTitle}
          headerActions={
            <span className="pr-1 font-mono text-xs text-muted-foreground tabular-nums">
              {items.length} {strings.memoryCounter} {limit}
            </span>
          }
        >
          <div className="p-3">{listBody}</div>
        </AdaptiveSheet>
      </>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{triggerButton}</PopoverTrigger>
      <PopoverContent align="end" className="w-[22rem] min-w-0 max-w-[calc(100vw-1rem)] p-1">
        <div className="max-h-[var(--radix-popover-content-available-height)] overflow-y-auto">
          {listBody}
        </div>
      </PopoverContent>
    </Popover>
  );
}
