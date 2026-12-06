import { Archive, LogIn, LogOut, MoreHorizontal, Pencil, RotateCcw, UserCog } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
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

import { stageTone } from '../../../shared/ui/board/stage-tone.js';
import { useJoinProject, useLeaveProject } from '../api/project-member-mutations.js';
import { useArchiveProject, useUnarchiveProject } from '../api/project-mutations.js';
import { useProjectTransitions } from '../api/project-transitions-api.js';
import { ProjectArchiveDialog } from './project-archive-dialog.js';
import { ProjectEditDialog } from './project-edit-dialog.js';
import { ProjectTransferDialog } from './project-transfer-dialog.js';

/** Ленивая подгрузка диалога «Схема маршрута», чтобы `@xyflow/react` не попадал в бандл карточки. */
const LazyRouteViewDialog = lazy(() =>
  import('../../../shared/workflow/route-view-dialog.js').then((m) => ({
    default: m.RouteViewDialog,
  })),
);

/**
 * Шапка карточки проекта рядом с названием (#856, #1199):
 * - кликабельный чип текущего статуса маршрута (открывает «Схему маршрута»);
 * - тихий бейдж «В архиве» при системной архивации (`archivedAt !== null`);
 * - тихая кнопка правки (pencil) при `canManage`;
 * - меню «⋯»: «В архив» (только для завершённых по `canArchive`), «Вернуть из архива»
 *   (`canUnarchive`), передача руководства, присоединиться/покинуть.
 * Смена рабочих статусов перенесена на нижнюю полосу кнопок (`ProjectProcessBar`).
 */
export function ProjectHeaderActions({ project }: { project: ProjectDetail }) {
  const archive = useArchiveProject();
  const unarchive = useUnarchiveProject();
  const join = useJoinProject(project.id);
  const leave = useLeaveProject(project.id);
  const [editOpen, setEditOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [routeOpen, setRouteOpen] = useState(false);
  const { data: transitions } = useProjectTransitions(
    project.id,
    routeOpen && project.archivedAt === null,
  );

  const hasArchiveAction = project.access.canArchive || project.access.canUnarchive;
  const hasMembershipAction = project.access.canJoin || project.access.canLeave;
  const hasMenu = hasArchiveAction || project.access.canTransfer || hasMembershipAction;
  const tone = stageTone[project.stage.color];

  return (
    <>
      {project.workflowId ? (
        <button
          type="button"
          onClick={() => setRouteOpen(true)}
          title={ui.automation.routeViewOfType}
          className={cn(
            'inline-flex h-6 shrink-0 cursor-pointer items-center gap-1.5 rounded border px-2 font-mono text-label font-medium tracking-[0.06em] transition-colors hover:brightness-110',
            tone.chip,
          )}
        >
          <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', tone.dot)} />
          <span className="leading-none pt-px whitespace-nowrap">{project.stage.name}</span>
        </button>
      ) : null}

      {project.archivedAt !== null ? (
        <span
          className="inline-flex h-6 shrink-0 items-center gap-1 rounded border border-border bg-muted/60 px-2 font-mono text-label font-medium tracking-[0.06em] text-muted-foreground"
          title={ui.projects.status.archived}
        >
          <Archive className="size-3 shrink-0" strokeWidth={1.75} />
          <span className="leading-none pt-px whitespace-nowrap">
            {ui.projects.status.archived}
          </span>
        </span>
      ) : null}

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

      {hasMenu ? (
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
      ) : null}

      {routeOpen && project.workflowId ? (
        <Suspense fallback={null}>
          <LazyRouteViewDialog
            open={routeOpen}
            onClose={() => setRouteOpen(false)}
            target={{
              workflowId: project.workflowId,
              stageId: project.stage.id,
              typeName: project.type?.name ?? project.name,
              projectTypeId: project.type?.id,
            }}
            transitions={transitions}
          />
        </Suspense>
      ) : null}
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
