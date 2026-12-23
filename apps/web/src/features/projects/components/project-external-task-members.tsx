import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import type { ProjectExternalTaskMember } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import {
  isDeactivatedUser,
  UserDeactivatedBadge,
} from '../../../shared/ui/user-deactivated-badge.js';

interface ProjectExternalTaskMembersSectionProps {
  /** Сотрудники вне состава закрытого проекта, участвующие в его активных задачах. */
  items: readonly ProjectExternalTaskMember[];
  /** Открыть карточку сотрудника в стеке слайдеров. */
  onOpenEmployee: (userId: string) => void;
  /** Открыть карточку конкретной активной задачи из поповера. */
  onOpenTask: (taskId: string) => void;
}

/**
 * Секция «Только в задачах» во вкладке «Участники» закрытого проекта (#1794):
 * показывает людей, которые НЕ состоят в проекте, но точечно привлечены к его
 * активным задачам. Кликабельный чип «Задач: N» раскрывает список этих задач
 * с переходом в карточку по клику.
 */
export function ProjectExternalTaskMembersSection({
  items,
  onOpenEmployee,
  onOpenTask,
}: ProjectExternalTaskMembersSectionProps) {
  if (items.length === 0) return null;

  return (
    <section className="mt-2 flex flex-col gap-2" aria-label={ui.projects.externalTasksSection}>
      <div className="flex flex-col gap-1">
        <NodeLabel label={ui.projects.externalTasksSection} count={items.length} />
        <p className="text-xs text-muted-foreground">{ui.projects.externalTasksHint}</p>
      </div>
      <ul className="flex flex-col">
        {items.map((item) => (
          <ExternalTaskMemberRow
            key={item.user.id}
            item={item}
            onOpenEmployee={() => onOpenEmployee(item.user.id)}
            onOpenTask={onOpenTask}
          />
        ))}
      </ul>
    </section>
  );
}

/** Одна строка секции «Только в задачах»: сотрудник слева и поповер-чип активных задач справа. */
function ExternalTaskMemberRow({
  item,
  onOpenEmployee,
  onOpenTask,
}: {
  item: ProjectExternalTaskMember;
  onOpenEmployee: () => void;
  onOpenTask: (taskId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const countLabel = ui.projects.externalTasksCount.replace('{count}', String(item.tasks.length));

  return (
    <li className="flex min-h-12 items-center gap-3 border-b border-border/60 px-2 py-2 last:border-b-0 hover:bg-accent/40">
      <button
        type="button"
        onClick={onOpenEmployee}
        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
      >
        <PersonAvatar
          name={item.user.displayName}
          avatarUrl={item.user.avatarUrl}
          className={cn('size-[1.4rem] shrink-0', isDeactivatedUser(item.user) && 'opacity-60')}
        />
        <span
          className={cn(
            'min-w-0 truncate text-sm font-medium',
            isDeactivatedUser(item.user) && 'text-muted-foreground',
          )}
        >
          {item.user.displayName}
        </span>
        <UserDeactivatedBadge user={item.user} />
      </button>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={`${countLabel} — ${item.user.displayName}`}
            className="ml-auto inline-flex h-[1.2rem] shrink-0 items-center gap-1 rounded border border-border px-1.5 optical-center text-label-sm font-medium text-muted-foreground tabular-nums transition-colors select-none hover:border-foreground/30 hover:bg-accent hover:text-foreground"
          >
            <span>{countLabel}</span>
            <ChevronDown className="size-[0.6rem] shrink-0" strokeWidth={1.75} aria-hidden />
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-80 p-1.5">
          <div className="px-2 py-1">
            <NodeLabel label={ui.projects.externalTasksListTitle} count={item.tasks.length} />
          </div>
          <ul className="mt-0.5 flex max-h-60 flex-col gap-0.5 overflow-y-auto">
            {item.tasks.map((task) => (
              <li key={task.id}>
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onOpenTask(task.id);
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
                >
                  <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
                    № {task.number}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-foreground">{task.title}</span>
                </button>
              </li>
            ))}
          </ul>
        </PopoverContent>
      </Popover>
      {/* Резерв ширины кнопки удаления из MemberRow, чтобы чипы стояли в одной вертикали. */}
      <span className="w-6 shrink-0" aria-hidden />
    </li>
  );
}
