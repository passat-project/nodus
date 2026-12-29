import {
  Archive,
  Link2,
  LogIn,
  LogOut,
  MoreHorizontal,
  Pencil,
  Pin,
  RotateCcw,
  UserCog,
} from 'lucide-react';
import { useState } from 'react';
import type { ProjectDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

import { copyCardLink } from '../../../shared/lib/card-link.js';
import { useJoinProject, useLeaveProject } from '../api/project-member-mutations.js';
import { useArchiveProject, useUnarchiveProject } from '../api/project-mutations.js';
import { useTogglePinProject } from '../api/project-pin-mutations.js';
import { ProjectArchiveDialog } from './project-archive-dialog.js';
import { ProjectEditDialog } from './project-edit-dialog.js';
import { ProjectTransferDialog } from './project-transfer-dialog.js';

/**
 * Шапка карточки проекта рядом с названием (#856, #1199):
 * остаётся максимально чистой, чтобы длинное название проекта не обрезалось —
 * - тихий бейдж «В архиве» при системной архивации (`archivedAt !== null`);
 * - тихая кнопка правки (pencil) при `canManage`;
 * - меню «⋯» показывается всегда: «Копировать ссылку», «В архив» (только для
 *   завершённых по `canArchive`), «Вернуть из архива» (`canUnarchive`), передача
 *   руководства, присоединиться/покинуть.
 * Статус маршрута и действия живут в системном поле «Статус» во вкладке «О проекте».
 */
export function ProjectHeaderActions({ project }: { project: ProjectDetail }) {
  const archive = useArchiveProject();
  const unarchive = useUnarchiveProject();
  const togglePin = useTogglePinProject();
  const join = useJoinProject(project.id);
  const leave = useLeaveProject(project.id);
  const [editOpen, setEditOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);

  const pinned = Boolean(project.isPinned);
  const pinLabel = pinned ? ui.projects.unpinProject : ui.projects.pinProject;
  const hasArchiveAction = project.access.canArchive || project.access.canUnarchive;
  const hasMembershipAction = project.access.canJoin || project.access.canLeave;
  const hasOtherActions = hasArchiveAction || project.access.canTransfer || hasMembershipAction;

  return (
    <>
      {project.archivedAt !== null ? (
        <span
          className="inline-flex h-6 shrink-0 items-center gap-1 rounded border border-border bg-muted/60 px-2 font-mono text-label font-medium tracking-[0.06em] text-muted-foreground"
          title={ui.projects.status.archived}
        >
          <Archive className="size-3 shrink-0" strokeWidth={1.75} />
          <span className="pt-px leading-none whitespace-nowrap">
            {ui.projects.status.archived}
          </span>
        </span>
      ) : null}

      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-pressed={pinned}
        onClick={() => togglePin.mutate({ id: project.id, pinned: !pinned })}
        aria-label={pinLabel}
        title={pinLabel}
        className={cn(
          pinned
            ? 'text-primary hover:text-primary'
            : 'text-muted-foreground hover:text-foreground',
        )}
      >
        <Pin className={cn('size-[0.7rem]', pinned && 'fill-current')} strokeWidth={1.75} />
      </Button>

      {project.access.canManage ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={() => setEditOpen(true)}
          aria-label={ui.projects.editProject}
          title={ui.projects.editProject}
          className="text-muted-foreground hover:text-foreground"
        >
          <Pencil className="size-3.5" strokeWidth={1.75} />
        </Button>
      ) : null}

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={ui.projects.actionsTitle}
            title={ui.projects.actionsTitle}
            className="text-muted-foreground"
          >
            <MoreHorizontal className="size-4" strokeWidth={1.75} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuItem onSelect={() => void copyCardLink({ kind: 'project', id: project.id })}>
            <Link2 className="size-3.5" strokeWidth={1.75} />
            {ui.common.copyLink}
          </DropdownMenuItem>
          {hasOtherActions ? <DropdownMenuSeparator /> : null}
          {project.access.canArchive ? (
            <DropdownMenuItem variant="destructive" onClick={() => setArchiveOpen(true)}>
              <Archive className="size-3.5" strokeWidth={1.75} />
              {ui.projects.statusArchive}
            </DropdownMenuItem>
          ) : null}
          {project.access.canUnarchive ? (
            <DropdownMenuItem
              disabled={unarchive.isPending}
              onClick={() => unarchive.mutate({ id: project.id })}
            >
              <RotateCcw className="size-3.5" strokeWidth={1.75} />
              {ui.projects.statusUnarchive}
            </DropdownMenuItem>
          ) : null}
          {project.access.canTransfer ? (
            <>
              {hasArchiveAction ? <DropdownMenuSeparator /> : null}
              <DropdownMenuItem onClick={() => setTransferOpen(true)}>
                <UserCog className="size-3.5" strokeWidth={1.75} />
                {ui.projects.transfer}
              </DropdownMenuItem>
            </>
          ) : null}
          {hasMembershipAction && (hasArchiveAction || project.access.canTransfer) ? (
            <DropdownMenuSeparator />
          ) : null}
          {project.access.canJoin ? (
            <DropdownMenuItem disabled={join.isPending} onClick={() => join.mutate()}>
              <LogIn className="size-3.5" strokeWidth={1.75} />
              {ui.projects.join}
            </DropdownMenuItem>
          ) : null}
          {project.access.canLeave ? (
            <DropdownMenuItem disabled={leave.isPending} onClick={() => leave.mutate()}>
              <LogOut className="size-3.5" strokeWidth={1.75} />
              {ui.projects.leave}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>

      <ProjectArchiveDialog
        name={project.name}
        open={archiveOpen}
        onCancel={() => setArchiveOpen(false)}
        onConfirm={() => {
          archive.mutate({ id: project.id });
          setArchiveOpen(false);
        }}
      />
      {transferOpen ? (
        <ProjectTransferDialog project={project} onClose={() => setTransferOpen(false)} />
      ) : null}
      {editOpen ? <ProjectEditDialog project={project} onClose={() => setEditOpen(false)} /> : null}
    </>
  );
}
