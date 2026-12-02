import { Check, ChevronsUpDown, Plus } from 'lucide-react';
import { ui, type KbSpaceSummary } from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

import { kbSpaceIconComponent, kbSpaceToneColor } from '../lib/kb-icons.js';

const t = ui.kb;

export interface KbSpaceSwitcherProps {
  spaces: readonly KbSpaceSummary[];
  activeSpaceId: string;
  canCreateSpace: boolean;
  onSelectSpace: (spaceId: string) => void;
  onCreateSpace: () => void;
}

/**
 * Компактный переключатель баз знаний в шапке левой панели дерева (#1208):
 * объединяет выбор корпоративных/проектных баз и создание новой базы в одном выпадающем
 * меню, оставляя максимум горизонтального пространства статье и редактору.
 */
export function KbSpaceSwitcher({
  spaces,
  activeSpaceId,
  canCreateSpace,
  onSelectSpace,
  onCreateSpace,
}: KbSpaceSwitcherProps) {
  const active = spaces.find((s) => s.id === activeSpaceId) ?? spaces[0] ?? null;
  const corporate = spaces.filter((s) => s.kind === 'corporate');
  const project = spaces.filter((s) => s.kind === 'project');
  const ActiveIcon = active ? kbSpaceIconComponent(active.icon) : null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t.tabSpaces}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-accent/60"
        >
          {active && ActiveIcon ? (
            <span
              style={{ color: kbSpaceToneColor(active.tone) }}
              className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted ring-1 ring-border"
            >
              <ActiveIcon className="size-4" />
            </span>
          ) : null}
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold text-foreground">
              {active?.name ?? t.tabSpaces}
            </div>
            {active ? (
              <div className="text-[11px] text-muted-foreground tabular-nums">
                {t.overviewStats(active.pageCount)}
              </div>
            ) : null}
          </div>
          <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="start" className="w-72">
        {corporate.length > 0 ? (
          <>
            <DropdownMenuLabel className="text-[11px] uppercase tracking-wider text-muted-foreground">
              {t.spacesCorporate}
            </DropdownMenuLabel>
            {corporate.map((space) => (
              <SpaceMenuItem
                key={space.id}
                space={space}
                active={space.id === activeSpaceId}
                onSelect={onSelectSpace}
              />
            ))}
          </>
        ) : null}

        {project.length > 0 ? (
          <>
            {corporate.length > 0 ? <DropdownMenuSeparator /> : null}
            <DropdownMenuLabel className="text-[11px] uppercase tracking-wider text-muted-foreground">
              {t.spacesProject}
            </DropdownMenuLabel>
            {project.map((space) => (
              <SpaceMenuItem
                key={space.id}
                space={space}
                active={space.id === activeSpaceId}
                onSelect={onSelectSpace}
              />
            ))}
          </>
        ) : null}

        {canCreateSpace ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onCreateSpace}>
              <Plus className="size-4" />
              {t.createSpace}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Пункт одной базы знаний в выпадающем меню переключения пространств. */
function SpaceMenuItem({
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
      <span className={cn('min-w-0 flex-1 truncate text-sm', active && 'font-medium')}>
        {space.name}
      </span>
      <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
        {space.pageCount}
      </span>
      {active ? <Check className="size-3.5 shrink-0 text-primary" /> : null}
    </DropdownMenuItem>
  );
}
