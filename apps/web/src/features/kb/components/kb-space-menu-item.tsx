import { Check } from 'lucide-react';
import type { KbSpaceSummary } from '@nodus/contracts';
import { DropdownMenuItem } from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

import { kbSpaceIconComponent, kbSpaceToneColor } from '../lib/kb-icons.js';

/** Пункт одной базы знаний в выпадающем меню переключения пространств `KbSpaceSwitcher`. */
export function KbSpaceMenuItem({
  space,
  active,
  onSelect,
}: {
  space: KbSpaceSummary;
  active: boolean;
  onSelect: (spaceId: string) => void;
}) {
  const Icon = kbSpaceIconComponent(space.icon);
  return (
    <DropdownMenuItem onSelect={() => onSelect(space.id)} className="gap-2 py-1.5">
      <span
        style={{ color: kbSpaceToneColor(space.tone) }}
        className="flex size-5 shrink-0 items-center justify-center rounded bg-muted ring-1 ring-border"
      >
        <Icon className="size-3" />
      </span>
      <span className={cn('min-w-0 flex-1 leading-snug text-sm', active && 'font-medium')}>
        {space.name}
      </span>
      <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
        {space.pageCount}
      </span>
      {active ? <Check className="size-3.5 shrink-0 text-primary" /> : null}
    </DropdownMenuItem>
  );
}
