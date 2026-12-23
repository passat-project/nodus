import { Archive, Lock } from 'lucide-react';
import { ui, type ProjectListItem } from '@nodus/contracts';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { cn } from '@nodus/ui/lib/utils';

import { primaryProjectRole } from '../lib/project-role.js';
import { stageTone } from '../ui/board/stage-tone.js';
import { PersonAvatar } from '../ui/person-avatar.js';
import { monoCell } from '../ui/person-cell.js';

/** Роль текущего пользователя — чип: руководитель — success, помощник —
 *  info, участник/наблюдатель — muted. Не участвую — прочерк. */
export function ProjectRoleChip({ project }: { project: ProjectListItem }) {
  const role = primaryProjectRole(project.myMembership);
  if (!role) return <span className={monoCell}>—</span>;
  const tone = role === 'manager' ? 'success' : role === 'assistant' ? 'info' : 'muted';
  return (
    <NodeChip tone={tone} className="shrink-0">
      {ui.projects.role[role]}
    </NodeChip>
  );
}

/** Видимость — чип: секретный с замком. */
export function ProjectVisibilityChip({ project }: { project: ProjectListItem }) {
  return (
    <NodeChip tone={project.visibility === 'secret' ? 'warning' : 'muted'} className="shrink-0">
      {project.visibility === 'secret' ? <Lock className="size-3" /> : null}
      {ui.projects.visibility[project.visibility]}
    </NodeChip>
  );
}

/** Статус маршрута проекта (#856): цвет и название стадии из маршрута типа;
 *  для держателя созревшей ручной вехи рядом персональный чип «Ждёт действия»
 *  (серый до суток, красный после суток, #1416); для архива — тихая иконка архива. */
export function ProjectStatusChip({ project }: { project: ProjectListItem }) {
  const tone = stageTone[project.stage.color];
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      <span
        className={cn(
          'inline-flex h-5 shrink-0 items-center gap-1.5 rounded border px-1.5 font-mono text-label font-medium tracking-[0.06em]',
          tone.chip,
        )}
      >
        <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', tone.dot)} />
        <span className="leading-none pt-px whitespace-nowrap">{project.stage.name}</span>
      </span>
      {project.requiresMyAction ? (
        <span title={ui.projects.actionWaitingHint} className="inline-flex shrink-0">
          <NodeChip
            tone={project.actionOverdue ? 'danger' : 'muted'}
            className="shrink-0 whitespace-nowrap"
          >
            {ui.projects.actionWaiting}
          </NodeChip>
        </span>
      ) : null}
      {project.archivedAt !== null ? (
        <span
          className="inline-flex shrink-0 items-center text-muted-foreground"
          title={ui.projects.status.archived}
        >
          <Archive className="size-3.5" strokeWidth={1.75} aria-hidden />
          <span className="sr-only">{ui.projects.status.archived}</span>
        </span>
      ) : null}
    </span>
  );
}

/** Превью аватарок и числа участников проекта в ячейке журнала. */
export function ProjectMemberPreview({ project }: { project: ProjectListItem }) {
  return (
    <>
      <span className="flex shrink-0 -space-x-1.5">
        {project.membersPreview.slice(0, 4).map((member) => (
          <PersonAvatar
            key={member.id}
            name={member.displayName}
            avatarUrl={member.avatarUrl}
            className="size-6 ring-2 ring-background"
          />
        ))}
      </span>
      <span className={monoCell}>{project.membersCount}</span>
    </>
  );
}
