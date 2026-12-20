import { Loader2, Lock } from 'lucide-react';
import { cn } from '@nodus/ui/lib/utils';

import type { ProcessSlotItem } from './process-button-slot.js';

/** Строка мобильной шторки действий слота процесса (#1283, единый замочек #1441). */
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
      disabled={Boolean(item.running)}
      aria-busy={item.running || undefined}
      data-blocked={item.blocked || undefined}
      data-slot-row-id={item.id}
      onClick={() => {
        if (item.running) return;
        onClose();
        item.onSelect();
      }}
      className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-foreground transition-colors active:bg-accent disabled:cursor-wait disabled:opacity-70"
    >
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
        <span className="shrink-0 text-muted-foreground">{item.icon}</span>
      )}
      <span className="min-w-0 flex-1">
        <span className={cn('block truncate', item.blocked && 'text-muted-foreground')}>
          {item.name}
        </span>
        {reasons ? (
          <span className="mt-0.5 block truncate text-xs font-normal text-muted-foreground">
            {reasons}
          </span>
        ) : null}
      </span>
    </button>
  );
}
