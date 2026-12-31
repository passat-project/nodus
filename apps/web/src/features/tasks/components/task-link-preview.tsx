import { ListTodo } from 'lucide-react';
import { isOpenState, ui, type TaskDetail } from '@nodus/contracts';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { cn } from '@nodus/ui/lib/utils';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import {
  EntityInlineLink,
  EntityInlineSkeleton,
  EntityInlineUnavailable,
} from '../../../shared/chat/entity-inline-link.js';
import {
  cachedEntityLabel,
  registerEntityHoverPreview,
  registerLinkPreview,
  type EntityHoverCardBodyProps,
  type LinkPreviewProps,
} from '../../../shared/chat/link-previews.js';
import {
  formatDateTimeCompact,
  formatDateTimeShort,
  shortPersonName,
} from '../../../shared/lib/format.js';
import { stageTone } from '../../../shared/ui/board/stage-tone.js';
import { ProcessTypeIdentityIcon } from '../../../shared/ui/process-type-identity-icon.js';
import { ProcessTypeGlyph } from '../../../shared/workflow/process-type-icon.js';
import { useTaskDetail } from '../api/tasks-api.js';

/** Карточка-сводка задачи в `HoverCard` при наведении на инлайн-ссылку (#1412):
 *  показывает полные метаданные без перегрузки самого сообщения и без обрезки подписей. */
export function TaskHoverPreview({ task }: { task: TaskDetail }) {
  const overdue =
    task.deadline !== null &&
    isOpenState(task.stage.systemState) &&
    new Date(task.deadline) < new Date();
  const priority = task.priority === 'high' || task.priority === 'urgent' ? task.priority : null;

  return (
    <div className="space-y-2 text-left">
      <div className="flex items-center gap-2">
        <ProcessTypeIdentityIcon
          color={task.type.color}
          icon={task.type.icon}
          fallback="task"
          className="size-6 rounded-md"
          iconClassName="size-[0.7rem]"
        />
        <span className="min-w-0 flex-1 text-xs font-medium text-muted-foreground">
          {task.type.name}
        </span>
        <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
          {ui.tasks.fieldNumber} {task.number}
        </span>
      </div>

      <p className="line-clamp-2 text-sm leading-snug font-medium text-foreground">{task.title}</p>

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        {priority ? (
          <NodeChip tone={priority === 'urgent' ? 'danger' : 'warning'} className="shrink-0">
            {ui.tasks.priority[priority]}
          </NodeChip>
        ) : null}
        <span className="inline-flex items-center gap-1.5 text-foreground/90">
          <span
            className={cn('size-1.5 shrink-0 rounded-full', stageTone[task.stage.color].dot)}
            aria-hidden
          />
          <span>{task.stage.name}</span>
        </span>
        {task.assignee ? (
          <>
            <span className="text-border" aria-hidden>
              ·
            </span>
            <span>{shortPersonName(task.assignee.displayName)}</span>
          </>
        ) : null}
      </div>

      {task.deadline ? (
        <div
          className={cn(
            'flex items-center gap-1.5 font-mono text-label-sm tabular-nums',
            overdue ? 'text-danger' : 'text-muted-foreground',
          )}
          title={formatDateTimeShort(task.deadline)}
        >
          <span>{formatDateTimeCompact(task.deadline)}</span>
          {overdue ? <span className="font-sans font-medium">{ui.tasks.overdue}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Инлайн-ссылка на задачу в мессенджере и Ленте проекта (#645, #1412):
 * deep-link `?cards=task:<id>` или `portal://task/<id>` разворачивается прямо в
 * потоке текста в значок типа задачи и кликабельное название с переносом на 2+ строки,
 * а при наведении открывает сводку с номером, стадией, ответственным и сроком.
 *
 * Нет доступа/задачи — нейтральная заглушка БЕЗ названия: закрытые задачи не
 * утекают тем, у кого нет прав. Данные живые: `tasksKeys.detail` инвалидируется
 * WS-событиями задачи.
 */
export function TaskLinkPreview({ id, passive }: LinkPreviewProps) {
  const { data: task, isLoading, isError } = useTaskDetail(id);
  const openCard = useOpenCard();

  if (isLoading) {
    const instant = cachedEntityLabel('task', id);
    if (instant) {
      return (
        <EntityInlineLink
          href={`?cards=task:${id}`}
          icon={<ListTodo className="size-[0.8rem]" strokeWidth={1.75} />}
          title={instant}
          onClick={() => openCard({ kind: 'task', id })}
          passive={passive}
        />
      );
    }
    return <EntityInlineSkeleton />;
  }
  if (isError || !task) {
    return (
      <EntityInlineUnavailable
        icon={<ListTodo className="size-[0.8rem]" strokeWidth={1.75} />}
        label={ui.tasks.linkPreviewUnavailable}
      />
    );
  }

  return (
    <EntityInlineLink
      href={`?cards=task:${task.id}`}
      icon={<ProcessTypeGlyph icon={task.type.icon} className="size-[0.8rem]" />}
      iconToneClass={stageTone[task.type.color].glyph}
      title={task.title}
      onClick={() => openCard({ kind: 'task', id: task.id })}
      preview={<TaskHoverPreview task={task} />}
      passive={passive}
    />
  );
}

/** Содержимое `HoverCard` задачи по `id` для живого чипа в композере (#1395). */
export function TaskHoverCardById({ id }: EntityHoverCardBodyProps) {
  const { data: task, isLoading, isError } = useTaskDetail(id);
  if (isLoading) return <EntityInlineSkeleton />;
  if (isError || !task) {
    return <p className="text-xs text-muted-foreground">{ui.tasks.linkPreviewUnavailable}</p>;
  }
  return <TaskHoverPreview task={task} />;
}

registerLinkPreview('task', TaskLinkPreview);
registerEntityHoverPreview('task', TaskHoverCardById);
