import type { ReactNode, RefObject } from 'react';
import { Clock, MessageSquare } from 'lucide-react';
import { ui, type TaskListItem } from '@nodus/contracts';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { cn } from '@nodus/ui/lib/utils';

import { stageTone } from '../ui/board/stage-tone.js';
import { DeadlineChip } from '../ui/deadline-chip.js';
import { PersonAvatar } from '../ui/person-avatar.js';
import { ProjectIdentityIcon } from '../ui/project-identity-icon.js';
import { formatDurationClock } from '../lib/minutes.js';

export interface MobileTaskListViewProps {
  /** Задачи, отфильтрованные и отсортированные в порядке списка. */
  tasks: readonly TaskListItem[];
  /** Идёт ли первичная загрузка. */
  isLoading: boolean;
  /** Идёт ли догрузка следующей страницы. */
  isFetchingNextPage: boolean;
  /** Показывать ли имя проекта в верхней строке карточки (внутри проекта можно скрыть). */
  showProject?: boolean;
  /** Содержимое пустого состояния, когда задач нет. */
  empty?: ReactNode;
  /** Открытие карточки задачи. */
  onOpenTask: (taskId: string) => void;
  /** Ref контейнера скролла для `useInfiniteSentinel`. */
  containerRef: RefObject<HTMLDivElement | null>;
  /** Ref элемента-маяка бесконечной прокрутки. */
  sentinelRef: RefObject<HTMLDivElement | null>;
}

/**
 * Общий одноколоночный мобильный список карточек задач (`< 768px`, #1283):
 * переиспользуется в журнале «Задачи», вкладке «Задачи» проекта и карточке
 * сотрудника без перекрёстных импортов между фичами (I6).
 */
export function MobileTaskListView({
  tasks,
  isLoading,
  isFetchingNextPage,
  showProject = true,
  empty,
  onOpenTask,
  containerRef,
  sentinelRef,
}: MobileTaskListViewProps) {
  if (isLoading) {
    return (
      <div className="flex flex-col gap-2.5 p-3">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-24 w-full rounded-xl" />
        ))}
      </div>
    );
  }

  if (tasks.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-4">
        {empty ?? (
          <p className="text-center text-sm text-muted-foreground">{ui.filters.notFound}</p>
        )}
      </div>
    );
  }

  return (
    <div ref={containerRef} className="h-full overflow-y-auto px-3 pt-2.5 pb-24">
      <div className="flex flex-col gap-2.5">
        {tasks.map((task) => {
          const tone = stageTone[task.stage.color] ?? stageTone.neutral;
          const spent = task.spentMinutes ?? 0;
          const commentsCount = task.commentsCount ?? 0;
          return (
            <button
              key={task.id}
              type="button"
              onClick={() => onOpenTask(task.id)}
              className="flex w-full flex-col gap-2 rounded-xl border border-border bg-card p-3 text-left transition-colors active:bg-accent/50"
            >
              {/* Верхняя строка: проект (или номер) + цветной статус-чип */}
              <div className="flex min-w-0 items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  {showProject && task.project ? (
                    <>
                      <ProjectIdentityIcon color={task.project.color} className="size-4 shrink-0" />
                      <span className="truncate text-xs text-muted-foreground">
                        {task.project.name}
                      </span>
                    </>
                  ) : (
                    <span className="font-mono text-xs text-muted-foreground tabular-nums">
                      #{task.number}
                    </span>
                  )}
                </div>
                <NodeChip className={cn('shrink-0 border', tone.chip)}>
                  <span className={cn('size-1.5 rounded-full', tone.dot)} />
                  <span>{task.stage.name}</span>
                </NodeChip>
              </div>

              {/* Название задачи (до 2 строк целиком, перенос длинных слов) */}
              <p className="line-clamp-2 text-sm leading-snug font-medium text-foreground wrap-anywhere">
                {task.title}
              </p>

              {/* Нижняя мета-строка: исполнитель (без искусственного потолка ширины), срок, время и чат */}
              <div className="flex min-w-0 items-center justify-between gap-2 pt-0.5">
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  {task.assignee ? (
                    <span className="flex min-w-0 items-center gap-1.5">
                      <PersonAvatar
                        name={task.assignee.displayName}
                        avatarUrl={task.assignee.avatarUrl}
                        decorative
                        className="size-6 shrink-0"
                      />
                      <span className="min-w-0 truncate text-xs text-muted-foreground">
                        {task.assignee.displayName}
                      </span>
                    </span>
                  ) : null}
                  {task.deadline ? (
                    <DeadlineChip deadline={task.deadline} state={task.stage.systemState} compact />
                  ) : null}
                </div>

                <div className="flex shrink-0 items-center gap-2.5 text-xs text-muted-foreground tabular-nums">
                  {spent > 0 ? (
                    <span
                      className="inline-flex items-center gap-1 font-mono"
                      aria-label={ui.tasks.timeTitle}
                    >
                      <Clock className="size-3.5" strokeWidth={1.75} />
                      {formatDurationClock(spent)}
                    </span>
                  ) : null}
                  {commentsCount > 0 ? (
                    <span
                      className="inline-flex items-center gap-1 font-mono"
                      aria-label={ui.nav.chat}
                    >
                      <MessageSquare className="size-3.5" strokeWidth={1.75} />
                      {commentsCount}
                    </span>
                  ) : null}
                </div>
              </div>
            </button>
          );
        })}
      </div>
      <div ref={sentinelRef} className="h-4 w-full" aria-hidden />
      {isFetchingNextPage ? (
        <div className="py-2 text-center text-xs text-muted-foreground">{ui.common.loading}</div>
      ) : null}
    </div>
  );
}
