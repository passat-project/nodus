import { useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Lock, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { TaskDetail, TaskFieldLock } from '@nodus/contracts';
import { taskHierarchyStrings, ui } from '@nodus/contracts';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import {
  fetchAllProjectMemberIds,
  projectsKeys,
  useProjectsList,
} from '../../../shared/api/projects-list.js';
import { useFieldLock } from '../../../shared/forms/field-lock-ui.js';
import { withoutPatronymic } from '../../../shared/lib/format.js';
import { ExternalInviteConfirmDialog } from '../../../shared/tasks/external-invite-confirm-dialog.js';
import { identityTone } from '../../../shared/ui/identity-tone.js';
import { ProjectPicker } from '../../../shared/ui/project-picker.js';
import { useUpdateTask } from '../api/task-edit-api.js';
import { TaskDetachConfirmDialog } from './task-reparent-confirm-dialog.js';

/**
 * Поле «Проект» в карточке задачи: клик по названию проекта открывает карточку
 * проекта; при праве правки рядом доступна кнопка выбора/смены проекта и
 * отвязки (если поле не обязательное), а у задачи без проекта — выбор прямо
 * по клику на «Не указано».
 */
export function TaskProjectField({
  task,
  required = false,
  lock,
}: {
  task: TaskDetail;
  required?: boolean;
  lock?: TaskFieldLock;
}) {
  const openCard = useOpenCard();
  const queryClient = useQueryClient();
  const update = useUpdateTask(task.id);
  const { editable, request, dialog } = useFieldLock(lock);
  const canEdit = task.access.canEdit && editable;
  const projectAccessible = task.project?.accessible !== false;
  const { data: projects } = useProjectsList({ enabled: canEdit && projectAccessible });
  const [pendingMove, setPendingMove] = useState<{
    projectId: string;
    projectName: string;
    externalNames: string[];
  } | null>(null);
  const [confirmDetach, setConfirmDetach] = useState(false);
  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setConfirmDetach(false);
    setPendingMove(null);
    return () => {
      // Отменяем незавершённый запрос состава при смене карточки или размонтировании (#1794).
      requestSeqRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [task.id]);

  /** Выполняет перепривязку задачи с учётом замка поля и оптимистично передаёт метаданные проекта (I4, #1968). */
  function commitProjectChange(next: string | null) {
    const target = next ? projects?.items.find((entry) => entry.id === next) : undefined;
    const optimisticProject =
      next === null
        ? null
        : target
          ? {
              id: target.id,
              code: target.code,
              name: target.name,
              color: target.color,
              visibility: target.visibility,
              accessible: true,
            }
          : undefined;
    request((reason) =>
      update.mutate({
        projectId: next,
        ...(optimisticProject !== undefined ? { optimisticProject } : {}),
        ...(reason ? { lockReason: reason } : {}),
      }),
    );
  }

  /** Сохраняет перепривязку задачи к выбранному проекту (или отвязку при `null`);
   *  при переносе в закрытый проект с внешними участниками задачи просит подтверждение (#1794). */
  async function handleChange(nextProjectId: string | undefined) {
    const next = nextProjectId ?? null;
    if (required && next === null) return;
    if (next === (task.project?.id ?? null)) return;
    // Отменяем предыдущий незавершённый выбор проекта против гонки ответов (#1794).
    const seq = ++requestSeqRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    if (next === null && task.project) {
      // Защита от случайного сброса проекта (вместе с папкой и хлебными крошками, #2068).
      setConfirmDetach(true);
      return;
    }
    if (next) {
      const target = projects?.items.find((entry) => entry.id === next);
      if (target?.visibility === 'secret') {
        try {
          const ids = await queryClient.fetchQuery({
            queryKey: projectsKeys.memberIds(next),
            queryFn: ({ signal }) => fetchAllProjectMemberIds(next, signal ?? controller.signal),
            staleTime: 30_000,
          });
          if (controller.signal.aborted || requestSeqRef.current !== seq) return;
          const memberIds = new Set(ids);
          const taskPeople = [
            task.creator,
            ...(task.assignee ? [task.assignee] : []),
            ...task.participants,
            ...task.observers,
          ];
          const seen = new Set<string>();
          const externalNames: string[] = [];
          for (const person of taskPeople) {
            if (seen.has(person.id) || memberIds.has(person.id)) continue;
            seen.add(person.id);
            externalNames.push(withoutPatronymic(person.displayName));
          }
          if (externalNames.length > 0) {
            setPendingMove({ projectId: next, projectName: target.name, externalNames });
            return;
          }
        } catch {
          if (controller.signal.aborted || requestSeqRef.current !== seq) return;
          // Если не удалось загрузить состав, сервер выполнит проверку сам.
        }
      }
    }
    if (controller.signal.aborted || requestSeqRef.current !== seq) return;
    commitProjectChange(next);
  }

  const h = taskHierarchyStrings;
  const folderName = task.nodeRef?.name ?? task.nodePath?.[task.nodePath.length - 1]?.name ?? null;
  const moveConfirmDialog = (
    <>
      <ExternalInviteConfirmDialog
        open={pendingMove !== null}
        names={pendingMove?.externalNames ?? []}
        projectName={pendingMove?.projectName ?? ''}
        confirmLabel={ui.tasks.externalInviteMoveConfirm}
        onCancel={() => setPendingMove(null)}
        onConfirm={() => {
          if (!pendingMove) return;
          const nextId = pendingMove.projectId;
          setPendingMove(null);
          commitProjectChange(nextId);
        }}
      />
      <TaskDetachConfirmDialog
        open={confirmDetach && task.project !== null}
        title={h.detachProjectTitle}
        confirmLabel={h.detachProjectConfirm}
        submitting={update.isPending}
        onCancel={() => setConfirmDetach(false)}
        onConfirm={() => {
          setConfirmDetach(false);
          commitProjectChange(null);
        }}
        description={
          <>
            <p>
              {h.detachProjectPrefix}{' '}
              <strong className="font-medium text-foreground">«{task.project?.name}»</strong>{' '}
              {folderName ? (
                <>
                  {h.detachProjectFolderSuffix}{' '}
                  <strong className="font-medium text-foreground">«{folderName}»</strong>.
                </>
              ) : (
                h.detachProjectNoFolderSuffix
              )}
            </p>
            {(task.subtasks?.length ?? 0) > 0 ? <p>{h.detachProjectSubtasksNote}</p> : null}
          </>
        }
      />
    </>
  );

  // Внешний участник задачи закрытого проекта (`accessible === false`):
  // видит название проекта с замком без перехода и без смены проекта (#1794).
  if (task.project && task.project.accessible === false) {
    return (
      <span
        title={ui.tasks.closedProjectNoAccess}
        className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground"
      >
        <span
          aria-hidden
          className={`size-1.5 shrink-0 rounded-full ${identityTone[task.project.color].dot}`}
        />
        <Lock className="size-[0.6rem] shrink-0 opacity-80" strokeWidth={1.75} aria-hidden />
        <span className="truncate">{task.project.name}</span>
      </span>
    );
  }

  if (!canEdit) {
    return task.project ? (
      <button
        type="button"
        title={task.project.name}
        className="flex min-w-0 items-center gap-1.5 text-sm text-info hover:underline"
        onClick={() => openCard({ kind: 'project', id: task.project?.id ?? '' })}
      >
        <span
          aria-hidden
          className={`size-1.5 shrink-0 rounded-full ${identityTone[task.project.color].dot}`}
        />
        {task.project.visibility === 'secret' ? (
          <Lock className="size-[0.6rem] shrink-0 opacity-75" strokeWidth={1.75} aria-hidden />
        ) : null}
        <span className="truncate">{task.project.name}</span>
      </button>
    ) : (
      <span>{ui.common.notSet}</span>
    );
  }

  if (!task.project) {
    return (
      <>
        {dialog}
        {moveConfirmDialog}
        <ProjectPicker
          value={undefined}
          onChange={(id) => void handleChange(id)}
          ariaLabel={ui.tasks.project}
          width="inline"
        >
          <button
            type="button"
            aria-label={ui.tasks.project}
            className="-mx-1 inline-flex h-6 max-w-full items-center gap-1 rounded-md px-1 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <span className="truncate">{ui.common.notSet}</span>
            <ChevronDown className="size-3 shrink-0 opacity-70" strokeWidth={1.75} />
          </button>
        </ProjectPicker>
      </>
    );
  }

  return (
    <>
      {dialog}
      {moveConfirmDialog}
      <div className="flex min-w-0 items-center gap-1">
        <button
          type="button"
          title={task.project.name}
          className="flex min-w-0 items-center gap-1.5 text-sm text-info hover:underline"
          onClick={() => openCard({ kind: 'project', id: task.project?.id ?? '' })}
        >
          <span
            aria-hidden
            className={`size-1.5 shrink-0 rounded-full ${identityTone[task.project.color].dot}`}
          />
          {task.project.visibility === 'secret' ? (
            <Lock className="size-[0.6rem] shrink-0 opacity-75" strokeWidth={1.75} aria-hidden />
          ) : null}
          <span className="truncate">{task.project.name}</span>
        </button>
        <ProjectPicker
          value={task.project.id}
          onChange={(id) => void handleChange(id)}
          ariaLabel={ui.tasks.project}
          width="inline"
        >
          <button
            type="button"
            aria-label={ui.tasks.project}
            title={ui.tasks.project}
            className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <ChevronDown className="size-3" strokeWidth={1.75} />
          </button>
        </ProjectPicker>
        {!required ? (
          <button
            type="button"
            aria-label={ui.filters.reset}
            title={ui.tasks.noProject}
            onClick={() => void handleChange(undefined)}
            className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <X className="size-3" strokeWidth={1.75} />
          </button>
        ) : null}
      </div>
    </>
  );
}
