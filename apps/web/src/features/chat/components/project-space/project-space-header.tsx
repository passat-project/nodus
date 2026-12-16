import {
  ArrowLeft,
  FolderTree,
  Inbox,
  LayoutList,
  ListTodo,
  Mail,
  Megaphone,
  MessageSquare,
  Search,
  SquareArrowOutUpRight,
} from 'lucide-react';
import { ui, type ProjectMessengerItem, type UnreadBuckets } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { useOpenCard } from '../../../../app/shell/use-card-stack.js';
import { ChatPanelToggle } from '../../../../shared/chat/chat-side-panel.js';
import type { CardTabDef } from '../../../../shared/ui/entity-card/card-tab-strip.js';
import { ProjectIdentityIcon } from '../../../../shared/ui/project-identity-icon.js';
import { OpenCardButton } from '../open-card-button.js';
import type { ProjectSidePanelView } from './project-side-panel.js';

/** Собирает набор вкладок `CardTabStrip` для реального проекта или «Без проекта» (#1510). */
export function buildProjectSpaceTabs(opts: {
  isVirtual: boolean;
  hasFolders: boolean;
  showLettersTab: boolean;
  channelUnread?: UnreadBuckets;
  generalUnread?: UnreadBuckets;
  foldersUnread: UnreadBuckets;
  tasksUnread: UnreadBuckets;
  lettersUnread: UnreadBuckets;
}): CardTabDef[] {
  const base: CardTabDef[] = [
    {
      id: 'feed',
      label: ui.chat.projectSpace.spaceTabFeed,
      icon: <LayoutList className="size-4 shrink-0" strokeWidth={1.75} />,
    },
  ];
  if (!opts.isVirtual) {
    base.push(
      {
        id: 'channel',
        label: ui.chat.projectSpace.spaceTabChannel,
        icon: <Megaphone className="size-4 shrink-0" strokeWidth={1.75} />,
        unread: opts.channelUnread,
      },
      {
        id: 'general',
        label: ui.chat.projectSpace.spaceTabGeneral,
        icon: <MessageSquare className="size-4 shrink-0" strokeWidth={1.75} />,
        unread: opts.generalUnread,
      },
    );
    if (opts.hasFolders) {
      base.push({
        id: 'folders',
        label: ui.chat.projectSpace.spaceTabFolders,
        icon: <FolderTree className="size-4 shrink-0" strokeWidth={1.75} />,
        unread: opts.foldersUnread,
      });
    }
  }
  base.push({
    id: 'tasks',
    label: ui.chat.projectSpace.spaceTabTasks,
    icon: <ListTodo className="size-4 shrink-0" strokeWidth={1.75} />,
    unread: opts.tasksUnread,
  });
  if (opts.showLettersTab) {
    base.push({
      id: 'letters',
      label: ui.chat.projectSpace.spaceTabLetters,
      icon: <Mail className="size-4 shrink-0" strokeWidth={1.75} />,
      unread: opts.lettersUnread,
    });
  }
  return base;
}

/**
 * Верхняя шапка `h-14` пространства проекта и виртуального пространства «Без проекта» (#1510):
 * для реального проекта показывает `ProjectIdentityIcon`, шифр, «Открыть проект», лупу поиска
 * по сообщениям проекта и кнопку панели «О проекте»; для «Без проекта» — только иконку и название.
 */
export function ProjectSpaceHeader({
  project,
  isVirtual,
  sidePanelOpen,
  sidePanelView,
  onToggleSearch,
  onToggleAbout,
  onBackToList,
}: {
  project: ProjectMessengerItem;
  isVirtual: boolean;
  sidePanelOpen: boolean;
  sidePanelView: ProjectSidePanelView;
  onToggleSearch: () => void;
  onToggleAbout: () => void;
  onBackToList?: () => void;
}) {
  const openCard = useOpenCard();

  return (
    <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-card px-4">
      {onBackToList ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={onBackToList}
          aria-label={ui.common.back}
          className="-ml-2 shrink-0 md:hidden"
        >
          <ArrowLeft className="size-4" strokeWidth={1.75} />
        </Button>
      ) : null}
      {isVirtual ? (
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <Inbox className="size-4" strokeWidth={1.75} />
        </span>
      ) : (
        <ProjectIdentityIcon
          color={project.color}
          icon={project.icon}
          className="size-8 rounded-lg"
          iconClassName="size-4"
        />
      )}
      <div className="min-w-0 flex-1 overflow-hidden">
        <div className="flex min-w-0 items-center gap-2">
          <h2
            className="min-w-0 truncate text-sm font-semibold text-foreground"
            title={project.name}
          >
            {project.name}
          </h2>
          {!isVirtual && project.code ? (
            <span className="hidden shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums sm:inline">
              {project.code}
            </span>
          ) : null}
          {!isVirtual && project.closed ? (
            <span className="inline-flex h-5 shrink-0 items-center rounded bg-muted px-1.5 text-[11px] leading-none font-medium text-muted-foreground">
              {ui.chat.projectSpace.closedProjectBadge}
            </span>
          ) : null}
        </div>
        {!isVirtual && project.code ? (
          <div className="truncate font-mono text-[11px] leading-tight text-muted-foreground tabular-nums sm:hidden">
            {project.code}
          </div>
        ) : null}
      </div>

      {!isVirtual ? (
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <div className="hidden md:flex">
            <OpenCardButton
              label={ui.chat.openProject}
              onClick={() => openCard({ kind: 'project', id: project.id })}
            />
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => openCard({ kind: 'project', id: project.id })}
            aria-label={ui.chat.openProject}
            title={ui.chat.openProject}
            className="text-muted-foreground hover:bg-accent hover:text-foreground md:hidden"
          >
            <SquareArrowOutUpRight className="size-4" strokeWidth={1.75} />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onToggleSearch}
            aria-label={ui.chat.projectSpace.searchInProjectHint}
            title={ui.chat.projectSpace.searchInProjectHint}
            className={
              sidePanelOpen && sidePanelView === 'search'
                ? 'bg-accent text-foreground'
                : 'text-muted-foreground hover:bg-accent hover:text-foreground'
            }
          >
            <Search className="size-4" strokeWidth={1.75} />
          </Button>
          <ChatPanelToggle
            open={sidePanelOpen && sidePanelView !== 'search'}
            onToggle={onToggleAbout}
          />
        </div>
      ) : null}
    </div>
  );
}
