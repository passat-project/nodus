import type { LetterAssignment, LetterDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { openCardViaBridge } from '../../../../shared/lib/card-bridge.js';
import { formatDate, formatMinutes, withoutPatronymic } from '../../../../shared/lib/format.js';
import { PersonAvatar } from '../../../../shared/ui/person-avatar.js';
import { isDeactivatedUser } from '../../../../shared/ui/user-deactivated-badge.js';
import { TaskStatusBadge } from '../../../../shared/ui/task-status-badge.js';
import { useLetterAssignments } from '../../api/letters-queries.js';
import { isAssignmentAction } from '../../lib/assignment-action.js';
import { useLetterActionRunner } from '../letter-action-runner.js';
import { LetterAssignmentAdd } from './letter-assignment-add.js';

const t = ui.letters.resolutionBlock;

/**
 * Поручения письма (#463): задачи, созданные кнопками письма, — строки в
 * грамматике подзадач карточки задачи (номер, название, срок, исполнитель,
 * статус). Клик открывает задачу поверх письма. Итог блока — «с итогом / всего»
 * и часы вместе с подзадачами: руководитель видит ход исполнения, не
 * открывая каждую задачу.
 */
export function LetterAssignmentsList({ letter }: { letter: LetterDetail }) {
  const { data, isError } = useLetterAssignments(letter.id);
  const runner = useLetterActionRunner(letter);
  const addAction = runner.actions.find(isAssignmentAction) ?? null;
  const items = data?.items ?? [];

  return (
    <section>
      <div className="flex h-7 items-center gap-3">
        <NodeLabel label={t.assignments} />
        {items.length > 0 ? (
          <span className="font-mono text-label-sm text-muted-foreground tabular-nums">
            {data?.closed ?? 0}/{items.length}
          </span>
        ) : null}
        {data && data.spentMinutes > 0 ? (
          <span className="ml-auto font-mono text-label-sm text-muted-foreground tabular-nums">
            {formatMinutes(data.spentMinutes)} {t.spent}
          </span>
        ) : null}
      </div>
      {isError ? (
        <p className="mt-1 text-sm text-destructive">{t.loadError}</p>
      ) : data && items.length === 0 && !addAction ? (
        <p className="mt-1 text-sm text-muted-foreground">{t.assignmentsEmpty}</p>
      ) : (
        <div className="mt-1 flex flex-col">
          {items.map((item) => (
            <AssignmentRow key={item.taskId} item={item} />
          ))}
          {addAction ? (
            <LetterAssignmentAdd
              letter={letter}
              action={addAction}
              onFullForm={() => runner.run(addAction)}
            />
          ) : null}
        </div>
      )}
      {runner.dialog}
    </section>
  );
}

function AssignmentRow({ item }: { item: LetterAssignment }) {
  const done = item.outcome !== null;
  return (
    <button
      type="button"
      onClick={(event) =>
        openCardViaBridge(
          { kind: 'task', id: item.taskId },
          event.currentTarget.getBoundingClientRect(),
        )
      }
      className="group/row -mx-2 flex min-h-8 items-center gap-2.5 rounded-md px-2 py-1 text-left transition-colors hover:bg-accent/40"
    >
      <span className="w-10 shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
        {item.number}
      </span>
      <span className={cn('min-w-0 flex-1 truncate text-sm', done && 'text-muted-foreground')}>
        {item.title}
      </span>
      {/* Колонки фиксированной ширины: срок, исполнитель и статус стоят
          друг под другом при любой длине названия статуса. */}
      <span className="w-24 shrink-0 text-right font-mono text-label-sm text-muted-foreground tabular-nums">
        {item.deadline ? formatDate(item.deadline) : ''}
      </span>
      <span
        title={
          item.assignee
            ? `${withoutPatronymic(item.assignee.displayName)}${isDeactivatedUser(item.assignee) ? ` (${ui.employees.statusDeactivated})` : ''}`
            : undefined
        }
        className="flex w-5 shrink-0 justify-center"
      >
        {item.assignee ? (
          <PersonAvatar
            name={item.assignee.displayName}
            avatarUrl={item.assignee.avatarUrl}
            className={cn('size-5', isDeactivatedUser(item.assignee) && 'opacity-60')}
          />
        ) : null}
      </span>
      <span className="flex w-28 shrink-0 justify-end">
        <TaskStatusBadge stage={item.stage} className="max-w-full truncate" />
      </span>
    </button>
  );
}
