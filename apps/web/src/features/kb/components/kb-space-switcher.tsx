import { useState } from 'react';
import {
  Archive,
  BookOpen,
  Check,
  ChevronDown,
  ExternalLink,
  Link2,
  Plus,
  Settings2,
  Unlink,
} from 'lucide-react';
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
import { KbSpaceMenuItem } from './kb-space-menu-item.js';

const t = ui.kb;

/** Параметры выпадающего переключателя баз знаний в начале хлебных крошек шапки. */
export interface KbSpaceSwitcherProps {
  spaces: readonly KbSpaceSummary[];
  activeSpaceId: string;
  canCreateSpace: boolean;
  canManageSpace?: boolean;
  onSelectSpace: (spaceId: string) => void;
  onCreateSpace: () => void;
  onOpenSpaceSettings?: () => void;
}

/**
 * Компактный переключатель баз знаний в начале хлебных крошек шапки (#1208):
 * объединяет выбор корпоративных/проектных баз, открытие настроек текущей базы
 * и создание новой базы, оставляя левую колонку 1-в-1 в стиле Мессенджера (`[Поиск… | +]`).
 */
export function KbSpaceSwitcher({
  spaces,
  activeSpaceId,
  canCreateSpace,
  canManageSpace = false,
  onSelectSpace,
  onCreateSpace,
  onOpenSpaceSettings,
}: KbSpaceSwitcherProps) {
  // Явный override видимости архивных для текущей базы: позволяет свернуть список даже внутри архивной БЗ (#1917).
  const [archivedOverride, setArchivedOverride] = useState<{
    spaceId: string;
    visible: boolean;
  } | null>(null);
  const active = spaces.find((s) => s.id === activeSpaceId) ?? spaces[0] ?? null;
  const corporate = spaces.filter((s) => s.kind === 'corporate' && !s.archivedAt);
  const project = spaces.filter((s) => s.kind === 'project' && !s.archivedAt);
  const archived = spaces.filter((s) => Boolean(s.archivedAt));
  const archivedVisible =
    archivedOverride?.spaceId === activeSpaceId
      ? archivedOverride.visible
      : Boolean(active?.archivedAt);
  const ActiveIcon = active ? kbSpaceIconComponent(active.icon) : null;
  const showSettings = Boolean(canManageSpace && onOpenSpaceSettings);

  return (
    <DropdownMenu onOpenChange={(open) => !open && setArchivedOverride(null)}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t.tabSpaces}
          title={active?.name ?? t.tabSpaces}
          className="inline-flex h-8 min-w-0 max-w-60 max-md:h-11 max-md:max-w-none max-md:flex-1 items-center gap-1.5 rounded-lg px-2 text-left transition-colors hover:bg-accent/60"
        >
          {active && ActiveIcon ? (
            <span
              style={{ color: kbSpaceToneColor(active.tone) }}
              className="flex size-5 shrink-0 items-center justify-center rounded bg-muted ring-1 ring-border"
            >
              <ActiveIcon className="size-3" />
            </span>
          ) : null}
          <span className="min-w-0 truncate text-sm font-semibold text-foreground">
            {active?.name ?? t.tabSpaces}
          </span>
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="start" className="w-72">
        {corporate.length > 0 ? (
          <>
            <DropdownMenuLabel className="text-[11px] uppercase tracking-wider text-muted-foreground">
              {t.spacesCorporate}
            </DropdownMenuLabel>
            {corporate.map((space) => (
              <KbSpaceMenuItem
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
              <KbSpaceMenuItem
                key={space.id}
                space={space}
                active={space.id === activeSpaceId}
                onSelect={onSelectSpace}
              />
            ))}
          </>
        ) : null}

        {archived.length > 0 ? (
          <>
            {corporate.length > 0 || project.length > 0 ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem
              onSelect={(e) => {
                e.preventDefault();
                setArchivedOverride({ spaceId: activeSpaceId, visible: !archivedVisible });
              }}
              className="gap-2 text-xs text-muted-foreground"
            >
              <Archive className="size-3.5" />
              <span className="flex-1">
                {archivedVisible ? t.hideArchivedSpaces : t.showArchivedSpaces}
              </span>
              <span className="font-mono text-[11px] tabular-nums">{archived.length}</span>
            </DropdownMenuItem>
            {archivedVisible ? (
              <>
                <DropdownMenuLabel className="text-[11px] uppercase tracking-wider text-muted-foreground">
                  {t.spacesArchived}
                </DropdownMenuLabel>
                {archived.map((space) => (
                  <KbSpaceMenuItem
                    key={space.id}
                    space={space}
                    active={space.id === activeSpaceId}
                    onSelect={onSelectSpace}
                  />
                ))}
              </>
            ) : null}
          </>
        ) : null}

        {showSettings || canCreateSpace ? (
          <>
            <DropdownMenuSeparator />
            {showSettings ? (
              <DropdownMenuItem onSelect={onOpenSpaceSettings}>
                <Settings2 className="size-4" />
                {t.editSpace}
              </DropdownMenuItem>
            ) : null}
            {canCreateSpace ? (
              <DropdownMenuItem onSelect={onCreateSpace}>
                <Plus className="size-4" />
                {t.createSpace}
              </DropdownMenuItem>
            ) : null}
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Параметры компактного переключателя баз во вкладке «База знаний» проекта. */
export interface KbProjectSpaceSwitcherProps {
  ownSpace: KbSpaceSummary | null;
  linkedSpaces: readonly KbSpaceSummary[];
  activeSpaceId: string;
  canManage: boolean;
  canManageSpace?: boolean;
  creatingOwn: boolean;
  onSelectSpace: (spaceId: string) => void;
  onCreateOwnSpace: () => void;
  onOpenLinkDialog: () => void;
  onUnlinkSpace: (spaceId: string) => void;
  onOpenFullModule: () => void;
  onOpenSpaceSettings?: () => void;
}

/**
 * Компактный выпадающий переключатель баз в начале хлебных крошек вкладки «База знаний» проекта (#1208):
 * объединяет собственную базу проекта, подключённые справочники, настройки базы и переход в полный раздел.
 */
export function KbProjectSpaceSwitcher({
  ownSpace,
  linkedSpaces,
  activeSpaceId,
  canManage,
  canManageSpace = false,
  creatingOwn,
  onSelectSpace,
  onCreateOwnSpace,
  onOpenLinkDialog,
  onUnlinkSpace,
  onOpenFullModule,
  onOpenSpaceSettings,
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
          className="inline-flex h-8 min-w-0 max-w-56 max-md:h-11 max-md:max-w-none max-md:flex-1 items-center gap-1.5 rounded-lg px-2 text-left transition-colors hover:bg-accent/60"
        >
          <span className="flex size-5 shrink-0 items-center justify-center rounded bg-muted text-primary ring-1 ring-border">
            {isOwnActive ? <BookOpen className="size-3" /> : <Link2 className="size-3" />}
          </span>
          <span className="min-w-0 truncate text-sm font-semibold text-foreground">
            {triggerLabel}
          </span>
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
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
        {canManageSpace && onOpenSpaceSettings ? (
          <DropdownMenuItem onSelect={onOpenSpaceSettings}>
            <Settings2 className="size-4" />
            {t.editSpace}
          </DropdownMenuItem>
        ) : null}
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
