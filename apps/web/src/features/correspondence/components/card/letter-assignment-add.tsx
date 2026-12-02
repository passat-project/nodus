import { CalendarDays, Maximize2, Plus, UserRound } from 'lucide-react';
import { useState } from 'react';
import type { LetterDetail, WorkflowAction } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useActiveUsersList } from '../../../../shared/api/users-list.js';
import { formatDate, withoutPatronymic } from '../../../../shared/lib/format.js';
import { DateTimePicker } from '../../../../shared/ui/date-time-picker.js';
import { PeoplePicker } from '../../../../shared/ui/people-picker.js';
import { PersonAvatar } from '../../../../shared/ui/person-avatar.js';
import { usePressLetterAction } from '../../api/letters-mutations.js';
import { assignmentStepOf } from '../../lib/assignment-action.js';

const t = ui.letters.resolutionBlock;

/**
 * «+ Поручение» блока «Поручения» (#463, вердикт владельца 07.12): строка
 * быстрого ввода в грамматике подзадач — название, исполнитель, срок;
 * Enter создаёт задачу типа «Поручение» и оставляет строку для следующей
 * (ГИП нарезает работу по письму подряд). «Полная форма» — окно того же
 * действия с формой создания типа. Под капотом — настроенное действие письма
 * (шаг «Создать задачи по шаблону» с формой): права, правила и журнал — как у
 * любой кнопки маршрута.
 */
export function LetterAssignmentAdd({
  letter,
  action,
  onFullForm,
}: {
  letter: LetterDetail;
  action: WorkflowAction;
  onFullForm: () => void;
}) {
  const press = usePressLetterAction();
  const { data: users } = useActiveUsersList();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState('');
  const [assigneeId, setAssigneeId] = useState<string | null>(null);
  const [deadline, setDeadline] = useState<Date | null>(null);
  const assignee = assigneeId ? users?.items.find((u) => u.id === assigneeId) : undefined;
  const stepId = assignmentStepOf(action);
  const blocked = action.blockedBy.length > 0;

  function reset() {
    setTitle('');
    setAssigneeId(null);
    setDeadline(null);
  }

  function submit() {
    const value = title.trim();
    if (!value || !stepId || press.isPending) return;
    press.mutate(
      {
        letterId: letter.id,
        action,
        body: {
          form: {
            steps: {
              [stepId]: {
                task: {
                  title: value,
                  ...(assigneeId ? { assigneeId } : {}),
                  ...(deadline ? { deadline: deadline.toISOString() } : {}),
                },
              },
            },
          },
        },
      },
      { onSuccess: reset },
    );
  }

  if (!editing) {
    return (
      <button
        type="button"
        disabled={blocked}
        onClick={() => setEditing(true)}
        className="-mx-2 flex min-h-8 items-center gap-2.5 rounded-md px-2 py-1 text-left text-sm text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground disabled:opacity-50"
      >
        <span className="flex w-10 shrink-0 items-center">
          <Plus className="size-3.5" strokeWidth={1.75} />
        </span>
        {t.add}
      </button>
    );
  }

  return (
    <div className="-mx-2 flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-md bg-accent/40 px-2 py-1.5">
      <div className="flex min-w-36 flex-1 items-center gap-2">
        <Plus className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
        <input
          autoFocus
          value={title}
          maxLength={200}
          disabled={press.isPending}
          aria-label={t.addTitle}
          placeholder={t.addTitle}
          title={t.addHint}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              submit();
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              reset();
              setEditing(false);
            }
          }}
          className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        />
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <DateTimePicker
          value={deadline}
          onChange={setDeadline}
          ariaLabel={t.addDeadline}
          clearLabel={ui.tasks.removeDeadline}
        >
          <button
            type="button"
            title={t.addDeadline}
            className="flex shrink-0 items-center gap-1 rounded px-1 py-0.5 font-mono text-label-sm text-muted-foreground tabular-nums hover:bg-accent hover:text-foreground"
          >
            {deadline ? formatDate(deadline.toISOString()) : <CalendarDays className="size-3.5" />}
          </button>
        </DateTimePicker>
        <PeoplePicker
          selectedIds={assigneeId ? [assigneeId] : []}
          onToggle={(id) => setAssigneeId(id)}
          ariaLabel={t.addAssignee}
        >
          <button
            type="button"
            title={assignee ? withoutPatronymic(assignee.displayName) : t.addAssignee}
            className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            {assignee ? (
              <PersonAvatar
                name={assignee.displayName}
                avatarUrl={assignee.avatarUrl}
                className="size-5"
              />
            ) : (
              <UserRound className="size-4" strokeWidth={1.75} />
            )}
          </button>
        </PeoplePicker>
        <button
          type="button"
          onClick={() => {
            reset();
            setEditing(false);
            onFullForm();
          }}
          title={t.addFullForm}
          aria-label={t.addFullForm}
          className="flex shrink-0 items-center gap-1 rounded px-1 py-0.5 text-label-sm text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <Maximize2 className="size-3.5" strokeWidth={1.75} />
          <span className="@max-[420px]:hidden">{t.addFullForm}</span>
        </button>
      </div>
    </div>
  );
}
