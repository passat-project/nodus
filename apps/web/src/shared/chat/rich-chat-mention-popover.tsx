import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { Popover, PopoverAnchor, PopoverContent } from '@nodus/ui/components/popover';

export interface MentionEditTarget {
  pos: number;
  id: string;
  label: string;
  rect: DOMRect;
}

/** Поповер редактирования склонения или удаления чипа `@упоминания` в `RichChatField`. */
export function RichMentionEditPopover({
  target,
  label,
  onLabelChange,
  onApply,
  onRemove,
  onClose,
}: {
  target: MentionEditTarget;
  label: string;
  onLabelChange: (next: string) => void;
  onApply: () => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  return (
    <Popover open onOpenChange={(open) => !open && onClose()}>
      <PopoverAnchor
        virtualRef={{
          current: { getBoundingClientRect: () => target.rect },
        }}
      />
      <PopoverContent
        mobileSheet={false}
        align="start"
        sideOffset={6}
        className="z-70 w-64 rounded-xl border border-border bg-popover p-2.5 shadow-md"
      >
        <div className="space-y-2">
          <Input
            value={label}
            onChange={(event) => onLabelChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                onApply();
              }
            }}
            className="h-8 text-xs"
            autoFocus
          />
          <div className="flex items-center justify-between gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={onRemove}
              className="h-7 px-2 text-xs text-danger hover:text-danger"
            >
              {ui.common.remove}
            </Button>
            <Button type="button" size="sm" onClick={onApply} className="h-7 px-2.5 text-xs">
              {ui.common.save}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
