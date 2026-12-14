import { Bell, BellOff, ChevronDown, Inbox, Pin, PinOff } from 'lucide-react';
import { Fragment, useRef, useState } from 'react';
import {
  NO_PROJECT_SPACE_ID,
  stripMentionTokens,
  stripRichTextToPlain,
  ui,
  type ProjectFeedCardKind,
  type ProjectMessengerItem,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@nodus/ui/components/context-menu';
import { Empty, EmptyTitle } from '@nodus/ui/components/empty';
import { cn } from '@nodus/ui/lib/utils';

import { InlineEntityText } from '../../../../shared/chat/message-text.js';
import { PriorityCountBadge } from '../../../../shared/chat/priority-count-badge.js';
import { usePatchMessengerProject } from '../../../../shared/chat/project-space-queries.js';
import { formatListTimestamp, withoutPatronymic } from '../../../../shared/lib/format.js';
import { ProjectIdentityIcon } from '../../../../shared/ui/project-identity-icon.js';
import { useInfiniteSentinel } from '../../../../shared/views/use-infinite-sentinel.js';
import { MuteProjectDialog } from './mute-project-dialog.js';

/** Короткая метка источника последней активности в превью строки проекта. */
function previewKindPrefix(kind: ProjectFeedCardKind): string {
  switch (kind) {
    case 'channel_post':
      return ui.chat.projectSpace.feedKindChannel;
    case 'project_chat':
      return ui.chat.projectSpace.feedKindGeneral;
    case 'project_node':
      return ui.chat.projectSpace.feedKindFolder;
    case 'task':
      return ui.chat.projectSpace.feedKindTask;
    case 'letter':
      return ui.chat.projectSpace.feedKindLetter;
  }
}

/**
 * Список проектов и виртуальной строки «Без проекта» во вкладке «Проекты» (#456, #1510):
 * 1 строка = 1 проект, закреплённые вверху в `rounded-xl border`, ПКМ-меню закрепления
 * и звука (с окном подтверждения при выключении звука всего проекта) и тоггл «Завершённые».
 */
export function ProjectList({
  projects,
  isLoading,
  hasNextPage,
  isFetchingNextPage,
  onLoadMore,
  activeProjectId,
  includeClosed,
  searching,
  unreadOnly = false,
  onToggleIncludeClosed,
  onSelect,
}: {
  projects: ProjectMessengerItem[];
  isLoading?: boolean;
  hasNextPage?: boolean;
  isFetchingNextPage?: boolean;
  onLoadMore?: () => void;
  activeProjectId?: string;
  includeClosed: boolean;
  searching: boolean;
  unreadOnly?: boolean;
  onToggleIncludeClosed: () => void;
  onSelect: (project: ProjectMessengerItem) => void;
}) {
  const patchProject = usePatchMessengerProject();
  const [muteTarget, setMuteTarget] = useState<ProjectMessengerItem | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  useInfiniteSentinel(scrollRef, sentinelRef, { hasNextPage, isFetchingNextPage, onLoadMore });

  if (isLoading) {
    return (
      <div className="flex flex-col gap-1 p-2">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="h-[68px] animate-pulse rounded-lg bg-muted/40" />
        ))}
      </div>
    );
  }

  const pinned = projects.filter((p) => p.pinned);
  const regular = projects.filter((p) => !p.pinned);

  function renderRowButton(project: ProjectMessengerItem, inPinnedBox: boolean) {
    const isVirtual = project.id === NO_PROJECT_SPACE_ID || project.virtual === 'no_project';
    const active = project.id === activeProjectId;
    const preview = project.lastPreview;
    return (
      <button
        type="button"
        onClick={() => onSelect(project)}
        className={cn(
          'flex items-start gap-3 rounded-lg py-2.5 text-left transition-colors hover:bg-accent/50',
          inPinnedBox
            ? 'w-full rounded-[calc(var(--radius-xl)-1px)] px-[calc(0.75rem-1px)]'
            : 'mx-1 w-[calc(100%-0.5rem)] px-3',
          active && 'bg-accent/60 hover:bg-accent/60',
        )}
      >
        {isVirtual ? (
          <span className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
            <Inbox className="size-5" strokeWidth={1.75} />
          </span>
        ) : (
          <ProjectIdentityIcon
            color={project.color}
            icon={project.icon}
            className="mt-0.5 size-10 rounded-lg"
            iconClassName="size-5"
          />
        )}
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-sm font-medium text-foreground" title={project.name}>
                {project.name}
              </span>
              {!isVirtual && project.closed ? (
                <span className="inline-flex h-5 shrink-0 items-center rounded bg-muted px-1.5 text-[11px] leading-none font-medium text-muted-foreground">
                  {ui.chat.projectSpace.closedProjectBadge}
                </span>
              ) : null}
              {!isVirtual && project.pinned ? (
                <Pin
                  aria-label={ui.chat.projectSpace.projectMenuPin}
                  className="size-3 shrink-0 text-muted-foreground"
                  strokeWidth={1.75}
                />
              ) : null}
              {!isVirtual && project.muted ? (
                <BellOff
                  aria-label={ui.chat.projectSpace.projectMenuMute}
                  className="size-3 shrink-0 text-muted-foreground"
                  strokeWidth={1.75}
                />
              ) : null}
            </span>
            {project.lastActivityAt ? (
              <span className="shrink-0 whitespace-nowrap font-mono text-label-sm text-muted-foreground tabular-nums">
                {formatListTimestamp(project.lastActivityAt)}
              </span>
            ) : null}
          </span>
          <span className="mt-0.5 flex items-center justify-between gap-2">
            <span className="h-[2.8em] min-w-0 flex-1 overflow-hidden text-xs leading-[1.4] text-muted-foreground">
              {preview ? (
                <span className="line-clamp-2 break-words">
                  <span className="text-foreground/75">
                    {previewKindPrefix(preview.branchKind)} ·{' '}
                    {withoutPatronymic(preview.authorName)}:
                  </span>{' '}
                  <InlineEntityText
                    text={stripMentionTokens(stripRichTextToPlain(preview.text))}
                    passive
                  />
                </span>
              ) : isVirtual ? (
                <span className="block truncate text-muted-foreground/80">
                  {ui.chat.projectSpace.noProjectSubtitle}
                </span>
              ) : project.code ? (
                <span className="block truncate font-mono text-label-sm text-muted-foreground/80 tabular-nums">
                  {project.code}
                </span>
              ) : null}
            </span>
            <PriorityCountBadge unread={project.unread} size="sm" />
          </span>
        </span>
      </button>
    );
  }

  function renderRow(project: ProjectMessengerItem, inPinnedBox: boolean) {
    const isVirtual = project.id === NO_PROJECT_SPACE_ID || project.virtual === 'no_project';
    if (isVirtual) {
      return <Fragment key={project.id}>{renderRowButton(project, inPinnedBox)}</Fragment>;
    }
    return (
      <ContextMenu key={project.id}>
        <ContextMenuTrigger asChild>{renderRowButton(project, inPinnedBox)}</ContextMenuTrigger>
        <ContextMenuContent className="w-52">
          <ContextMenuItem
            onSelect={() =>
              patchProject.mutate({
                projectId: project.id,
                body: { pinned: !project.pinned },
              })
            }
          >
            {project.pinned ? (
              <PinOff className="size-4" strokeWidth={1.75} />
            ) : (
              <Pin className="size-4" strokeWidth={1.75} />
            )}
            {project.pinned
              ? ui.chat.projectSpace.projectMenuUnpin
              : ui.chat.projectSpace.projectMenuPin}
          </ContextMenuItem>
          <ContextMenuItem
            onSelect={() => {
              if (project.muted) {
                patchProject.mutate({ projectId: project.id, body: { muted: false } });
              } else {
                setMuteTarget(project);
              }
            }}
          >
            {project.muted ? (
              <Bell className="size-4" strokeWidth={1.75} />
            ) : (
              <BellOff className="size-4" strokeWidth={1.75} />
            )}
            {project.muted
              ? ui.chat.projectSpace.projectMenuUnmute
              : ui.chat.projectSpace.projectMenuMute}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    );
  }

  const emptyTitle = unreadOnly
    ? ui.chat.projectSpace.unreadOnlyEmpty
    : searching
      ? ui.chat.projectSpace.projectsSearchEmpty
      : ui.chat.projectSpace.projectsEmpty;

  return (
    <>
      <div
        ref={scrollRef}
        className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto pb-20 md:pb-2"
        data-no-scrollbar
      >
        {projects.length === 0 ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <Empty>
              <EmptyTitle>{emptyTitle}</EmptyTitle>
            </Empty>
          </div>
        ) : (
          <>
            {pinned.length > 0 ? (
              <div className="mx-1 mt-1 mb-1 rounded-xl border border-border">
                {pinned.map((project, index) => (
                  <Fragment key={project.id}>
                    {index > 0 ? <div className="mx-3 h-px bg-border/60" /> : null}
                    {renderRow(project, true)}
                  </Fragment>
                ))}
              </div>
            ) : null}
            {regular.map((project, index) => (
              <Fragment key={project.id}>
                {index > 0 || pinned.length > 0 ? <div className="mx-4 h-px bg-border/40" /> : null}
                {renderRow(project, false)}
              </Fragment>
            ))}
          </>
        )}

        {hasNextPage ? <div ref={sentinelRef} aria-hidden className="h-px" /> : null}
      </div>

      {/* Закреплённый подвал «Завершённые» у нижнего края списка проектов (#1510). */}
      {!searching ? (
        <div className="shrink-0 border-t border-border/60 bg-card px-2 py-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onToggleIncludeClosed}
            className="w-full justify-start text-muted-foreground active:translate-y-0"
          >
            <ChevronDown
              className={cn('size-4 transition-transform', includeClosed && 'rotate-180')}
              strokeWidth={1.75}
            />
            {includeClosed ? ui.chat.projectSpace.hideClosed : ui.chat.projectSpace.showClosed}
          </Button>
        </div>
      ) : null}

      <MuteProjectDialog
        projectName={muteTarget?.name ?? ''}
        open={muteTarget !== null}
        pending={patchProject.isPending}
        onCancel={() => setMuteTarget(null)}
        onConfirm={() => {
          if (!muteTarget) return;
          patchProject.mutate(
            { projectId: muteTarget.id, body: { muted: true } },
            { onSettled: () => setMuteTarget(null) },
          );
        }}
      />
    </>
  );
}
