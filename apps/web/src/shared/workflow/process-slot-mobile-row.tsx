import { CircleSlash, Loader2 } from 'lucide-react';
import { cn } from '@nodus/ui/lib/utils';

import type { ProcessSlotItem } from './process-button-slot.js';

/** Строка мобильной шторки действий слота процесса (#1283). */
export function MobileSlotSheetRow({
  item,
  onClose,
}: {
  item: ProcessSlotItem;
  onClose: () => void;
}) {
  const reasons = item.blocked && item.blockedText ? item.blockedText : null;
  return (
    <button
      type="button"
      data-blocked={item.blocked || undefined}
      data-slot-row-id={item.id}
      onClick={() => {
        onClose();
        item.onSelect();
      }}
      className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-foreground transition-colors active:bg-accent"
    >
      {item.running ? (
        <Loader2
          className="size-4 shrink-0 animate-spin text-muted-foreground"
          strokeWidth={1.75}
        />
      ) : (
        <span className="shrink-0 text-muted-foreground">{item.icon}</span>
      )}
      <span className="min-w-0 flex-1">
        <span className={cn('block truncate', item.blocked && 'text-muted-foreground')}>
          {item.name}
        </span>
        {reasons ? (
          <span className="mt-0.5 flex items-center gap-1 text-xs font-normal text-muted-foreground">
            <CircleSlash className="size-3 shrink-0 text-danger" strokeWidth={1.75} aria-hidden />
            <span className="truncate">{reasons}</span>
          </span>
        ) : null}
      </span>
    </button>
  );
}
