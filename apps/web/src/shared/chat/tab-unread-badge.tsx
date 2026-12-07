import { CountBadge } from '@nodus/ui/components/count-badge';
import { cn } from '@nodus/ui/lib/utils';

/** Число непрочитанных на вкладке топбара и мессенджера (#409): единый
 *  компактный счётчик `CountBadge` (`dangerOutline`), как в списке бесед —
 *  без лишних зазоров и с пересчётом контура при изменении. Ноль не рендерится. */
export function TabUnreadBadge({ count, className }: { count: number; className?: string }) {
  if (count <= 0) return null;
  return (
    <CountBadge
      count={count}
      tone="dangerOutline"
      size="sm"
      className={cn('ml-1.5 shrink-0', className)}
    />
  );
}
