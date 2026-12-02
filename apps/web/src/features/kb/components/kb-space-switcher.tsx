import { BookOpen, Check, ChevronsUpDown, ExternalLink, Link2, Plus, Unlink } from 'lucide-react';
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
          title={active?.name ?? t.tabSpaces}
          className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg px-1.5 text-left transition-colors hover:bg-accent/60"
        >
          {active && ActiveIcon ? (
            <span
              style={{ color: kbSpaceToneColor(active.tone) }}
              className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted ring-1 ring-border"
            >
              <ActiveIcon className="size-3.5" />
            </span>
          ) : null}
          <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
            {active?.name ?? t.tabSpaces}
          </span>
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

/** Параметры компактного переключателя баз во вкладке «База знаний» проекта. */
export interface KbProjectSpaceSwitcherProps {
  ownSpace: KbSpaceSummary | null;
  linkedSpaces: readonly KbSpaceSummary[];
  activeSpaceId: string;
  canManage: boolean;
  creatingOwn: boolean;
  onSelectSpace: (spaceId: string) => void;
  onCreateOwnSpace: () => void;
  onOpenLinkDialog: () => void;
  onUnlinkSpace: (spaceId: string) => void;
  onOpenFullModule: () => void;
}

/**
 * Компактный выпадающий переключатель баз в шапке вкладки «База знаний» проекта (#1208):
 * объединяет собственную базу проекта, подключённые корпоративные справочники,
 * привязку/отвязку справочника и переход в полный модуль БЗ в одной строке `h-12`.
 */
export function KbProjectSpaceSwitcher({
  ownSpace,
  linkedSpaces,
  activeSpaceId,
  canManage,
  creatingOwn,
  onSelectSpace,
  onCreateOwnSpace,
  onOpenLinkDialog,
  onUnlinkSpace,
  onOpenFullModule,
}: KbProjectSpaceSwitcherProps) {
  const isOwnActive = Boolean(ownSpace && activeSpaceId === ownSpace.id);
  const activeLinked = linkedSpaces.find((s) => s.id === activeSpaceId) ?? null;
  const triggerLabel = isOwnActive
    ? t.projectSpaceShort
    : (activeLinked?.name ?? ownSpace?.name ?? t.title);
  const triggerTitle = isOwnActive ? (ownSpace?.name ?? t.projectSpaceShort) : triggerLabel;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t.tabSpaces}
          title={triggerTitle}
          className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg px-1.5 text-left transition-colors hover:bg-accent/60"
        >
          <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-primary ring-1 ring-border">
            {isOwnActive ? <BookOpen className="size-3.5" /> : <Link2 className="size-3.5" />}
          </span>
          <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
            {triggerLabel}
          </span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="start" className="w-72">
        {ownSpace ? (
          <DropdownMenuItem onSelect={() => onSelectSpace(ownSpace.id)} className="gap-2 py-1.5">
            <BookOpen className="size-4 shrink-0 text-primary" />
            <span className={cn('min-w-0 flex-1 leading-snug', isOwnActive && 'font-medium')}>
              {ownSpace.name}
            </span>
            {isOwnActive ? <Check className="size-3.5 shrink-0 text-primary" /> : null}
          </DropdownMenuItem>
        ) : canManage ? (
          <DropdownMenuItem disabled={creatingOwn} onSelect={onCreateOwnSpace}>
            <Plus className="size-4" />
            {t.createProjectSpace}
          </DropdownMenuItem>
        ) : null}

        {linkedSpaces.length > 0 ? (
          <>
            {ownSpace || canManage ? <DropdownMenuSeparator /> : null}
            <DropdownMenuLabel className="text-[11px] uppercase tracking-wider text-muted-foreground">
              {t.linkedSpacesTitle}
            </DropdownMenuLabel>
            {linkedSpaces.map((linked) => {
              const active = linked.id === activeSpaceId;
              return (
                <div key={linked.id} role="group" className="flex items-center gap-0.5 pr-1">
                  <DropdownMenuItem
                    onSelect={() => onSelectSpace(linked.id)}
                    className="min-w-0 flex-1 gap-2 py-1.5"
                  >
                    <Link2 className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className={cn('min-w-0 flex-1 leading-snug', active && 'font-medium')}>
                      {linked.name}
                    </span>
                    {active ? <Check className="size-3.5 shrink-0 text-primary" /> : null}
                  </DropdownMenuItem>
                  {canManage ? (
                    <DropdownMenuItem
                      onSelect={() => onUnlinkSpace(linked.id)}
                      title={t.unlinkSpace}
                      aria-label={`${t.unlinkSpace}: ${linked.name}`}
                      className="flex size-7 shrink-0 items-center justify-center p-0 text-muted-foreground focus:text-danger"
                    >
                      <Unlink className="size-3.5" />
                    </DropdownMenuItem>
                  ) : null}
                </div>
              );
            })}
          </>
        ) : null}

        <DropdownMenuSeparator />
        {canManage ? (
          <DropdownMenuItem onSelect={onOpenLinkDialog}>
            <Link2 className="size-4" />
            {t.linkSpaceButton}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onSelect={onOpenFullModule}>
          <ExternalLink className="size-4" />
          {t.openFullModule}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
