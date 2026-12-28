import type { ReactNode } from 'react';
import type { TaskListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { uiPx } from '../../../shared/ui/ui-scale.js';
import type { GroupedTaskTreeMeta } from '../lib/grouped-task-tree.js';

/**
 * Ячейка названия задачи в сгруппированной таблице (#1926): отступ по
 * глубине, кнопка раскрытия ветки (как в дереве-журнале) и счётчик `+N`
 * скрытых потомков у свёрнутого родителя. Клики по кнопке не открывают
 * карточку задачи.
 */
export function GroupedTaskTitle({
  task,
  meta,
  onToggleBranch,
  children,
}: {
  task: TaskListItem;
  meta: GroupedTaskTreeMeta | undefined;
  onToggleBranch: (taskId: string) => void;
  children: ReactNode;
}) {
  if (!meta) return <>{children}</>;
  return (
    <>
      {meta.depth > 0 ? (
        <span aria-hidden className="shrink-0" style={{ width: uiPx(meta.depth * 16) }} />
      ) : null}
      {meta.hasChildren ? (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onToggleBranch(task.id);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
          }}
          aria-expanded={!meta.collapsed}
          aria-label={meta.collapsed ? ui.tasks.expandBranch : ui.tasks.collapseBranch}
          className="flex size-[18px] shrink-0 cursor-pointer items-center justify-center text-port/70 transition-colors hover:text-port"
        >
          <svg width={18} height={18} viewBox="0 0 18 18" aria-hidden>
            <circle cx={9} cy={9} r={7} fill="var(--card)" stroke="currentColor" strokeWidth={1} />
            <path
              d={meta.collapsed ? 'M6,9 L12,9 M9,6 L9,12' : 'M6,9 L12,9'}
              stroke="currentColor"
              strokeWidth={1.25}
            />
          </svg>
        </button>
      ) : (
        <span aria-hidden className="size-[18px] shrink-0" />
      )}
      {children}
      {meta.collapsed && meta.childCount > 0 ? (
        <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
          +{meta.childCount}
        </span>
      ) : null}
    </>
  );
}
