import { Plus, X } from 'lucide-react';
import { useState } from 'react';
import type { TaskDetail, TaskFieldLock, TaskParticipantRole, UserRef } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useProjectMemberIds } from '../../../shared/api/projects-list.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useFieldLock } from '../../../shared/forms/field-lock-ui.js';
import { withoutPatronymic } from '../../../shared/lib/format.js';
import { AbsenceBadge } from '../../../shared/absences/absence-badge.js';
import { ExternalInviteConfirmDialog } from '../../../shared/tasks/external-invite-confirm-dialog.js';
import { PeoplePicker, type PeoplePickerProjectContext } from '../../../shared/ui/people-picker.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import {
  isDeactivatedUser,
  UserDeactivatedBadge,
} from '../../../shared/ui/user-deactivated-badge.js';
import {
  useAddTaskParticipant,
  useRemoveTaskParticipant,
  useSetTaskAssignee,
} from '../api/participants-api.js';

/**
 * Поле людей карточки задачи (модель Битрикс24): чипы «аватар + имя» с
 * крестиком снятия по ховеру и «+» с поиском по справочнику. Соисполнители
 * и наблюдатели — участники задачи (их же состав у чата задачи, #252);
 * права — `access.canManageParticipants`, наблюдатель может снять себя.
 * В закрытом проекте пикер разделяет участников проекта и внешних сотрудников,
 * а при добавлении внешнего просит явное подтверждение (#1794).
 */
export function TaskPeopleField({
  task,
  role,
  lock,
}: {
  task: TaskDetail;
  role: TaskParticipantRole;
  /** Замок участников (#496): без `canEdit` — только чтение, иначе причина. */
  lock?: TaskFieldLock;
}) {
  const meId = useAuthStore((s) => s.user?.id);
  const add = useAddTaskParticipant(task.id);
  const remove = useRemoveTaskParticipant(task.id);
  const people = role === 'coexecutor' ? task.participants : task.observers;
  const { editable, request, dialog } = useFieldLock(lock);
  const canManage = task.access.canManageParticipants && editable;
  const label = role === 'coexecutor' ? ui.tasks.participants : ui.tasks.watchers;
  const isAccessibleClosedProject =
    task.project?.visibility === 'secret' && task.project.accessible !== false;
  const { memberIds } = useProjectMemberIds(
    task.project?.id,
    isAccessibleClosedProject && canManage,
  );
  const projectContext: PeoplePickerProjectContext | null =
    isAccessibleClosedProject && memberIds ? { visibility: 'secret', memberIds } : null;
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pendingExternal, setPendingExternal] = useState<{
    userId: string;
    displayName: string;
  } | null>(null);

  /** Добавляет или снимает участника задачи с учётом замка поля. */
  function commitToggle(userId: string, displayName?: string, exists = false) {
    request((reason) => {
      if (exists) remove.mutate({ userId, ...(reason ? { lockReason: reason } : {}) });
      else
        add.mutate({
          userId,
          role,
          ...(displayName ? { userName: displayName } : {}),
          ...(reason ? { lockReason: reason } : {}),
        });
    });
  }

  function toggle(userId: string, user?: { displayName: string }) {
    const exists = people.some((p) => p.id === userId);
    if (!exists && projectContext && !projectContext.memberIds.has(userId)) {
      // Закрываем пикер до открытия модального подтверждения — без наложения двух слоёв Radix (#1794).
      setPickerOpen(false);
      setPendingExternal({
        userId,
        displayName: user?.displayName ?? userId,
      });
      return;
    }
    commitToggle(userId, user?.displayName, exists);
  }

  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
      {people.length === 0 && !canManage ? ui.common.notSet : null}
      {people.map((p) => (
        <PersonChip
          key={p.id}
          person={p}
          onRemove={
            canManage || (role === 'observer' && p.id === meId)
              ? () =>
                  request((reason) =>
                    remove.mutate({ userId: p.id, ...(reason ? { lockReason: reason } : {}) }),
                  )
              : undefined
          }
        />
      ))}
      {dialog}
      {canManage ? (
        <PeoplePicker
          multiple
          open={pickerOpen}
          onOpenChange={setPickerOpen}
          selectedIds={people.map((p) => p.id)}
          // Ответственный — не участник (сервер вернёт 400); постановщик
          // может быть наблюдателем/соисполнителем — как в Битрикс24.
          excludeIds={task.assignee ? [task.assignee.id] : []}
          projectContext={projectContext}
          onToggle={toggle}
          ariaLabel={`${ui.common.add}: ${label}`}
          width="inline"
        >
          <button
            type="button"
            className={cn(
              'inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
              // Пустое поле: «+ Добавить» по левой кромке значений.
              people.length === 0 && '-ml-1.5',
            )}
          >
            <Plus className="size-[0.8rem]" strokeWidth={1.75} />
            {people.length === 0 ? ui.common.add : null}
          </button>
        </PeoplePicker>
      ) : null}
      {isAccessibleClosedProject && task.project ? (
        <ExternalInviteConfirmDialog
          open={pendingExternal !== null}
          names={pendingExternal ? [withoutPatronymic(pendingExternal.displayName)] : []}
          projectName={task.project.name}
          onCancel={() => setPendingExternal(null)}
          onConfirm={() => {
            if (!pendingExternal) return;
            const next = pendingExternal;
            setPendingExternal(null);
            commitToggle(next.userId, next.displayName, false);
          }}
        />
      ) : null}
    </span>
  );
}

/** Ответственный: имя — триггер смены (право `canEdit`). В закрытом проекте
 *  показывает секции пикера и запрашивает подтверждение при выборе внешнего сотрудника (#1794). */
export function TaskAssigneeField({
  task,
  lock,
}: {
  task: TaskDetail;
  /** Замок ответственного (#496): причина правки или только чтение. */
  lock?: TaskFieldLock;
}) {
  const setAssignee = useSetTaskAssignee(task.id);
  const { editable, request, dialog } = useFieldLock(lock);
  const canEdit = task.access.canEdit && editable;
  const isAccessibleClosedProject =
    task.project?.visibility === 'secret' && task.project.accessible !== false;
  const { memberIds } = useProjectMemberIds(task.project?.id, isAccessibleClosedProject && canEdit);
  const projectContext: PeoplePickerProjectContext | null =
    isAccessibleClosedProject && memberIds ? { visibility: 'secret', memberIds } : null;
  const [pendingExternal, setPendingExternal] = useState<{
    userId: string;
    displayName: string;
  } | null>(null);
  const current = task.assignee ? <PersonChip person={task.assignee} /> : ui.common.notSet;
  if (!canEdit) return <>{current}</>;

  /** Назначает нового ответственного с учётом замка поля. */
  function commitAssignee(userId: string, displayName?: string) {
    request((reason) =>
      setAssignee.mutate({
        assigneeId: userId,
        ...(displayName ? { userName: displayName } : {}),
        ...(reason ? { lockReason: reason } : {}),
      }),
    );
  }

  return (
    <>
      <PeoplePicker
        selectedIds={task.assignee ? [task.assignee.id] : []}
        projectContext={projectContext}
        onToggle={(userId, user) => {
          if (userId === task.assignee?.id) return;
          if (projectContext && !projectContext.memberIds.has(userId)) {
            setPendingExternal({
              userId,
              displayName: user?.displayName ?? userId,
            });
            return;
          }
          commitAssignee(userId, user?.displayName);
        }}
        ariaLabel={ui.tasks.assignee}
        width="inline"
      >
        <button
          type="button"
          className="-mx-1 flex min-h-6 min-w-0 max-w-full items-center rounded-md px-1 py-0.5 text-left transition-colors hover:bg-accent"
        >
          {current}
        </button>
      </PeoplePicker>
      {dialog}
      {isAccessibleClosedProject && task.project ? (
        <ExternalInviteConfirmDialog
          open={pendingExternal !== null}
          names={pendingExternal ? [withoutPatronymic(pendingExternal.displayName)] : []}
          projectName={task.project.name}
          onCancel={() => setPendingExternal(null)}
          onConfirm={() => {
            if (!pendingExternal) return;
            const next = pendingExternal;
            setPendingExternal(null);
            commitAssignee(next.userId, next.displayName);
          }}
        />
      ) : null}
    </>
  );
}

function PersonChip({ person, onRemove }: { person: UserRef; onRemove?: () => void }) {
  const deactivated = isDeactivatedUser(person);
  return (
    <span className="group/chip inline-flex min-h-6 min-w-0 max-w-full items-center gap-2 rounded-md text-sm">
      <PersonAvatar
        name={person.displayName}
        avatarUrl={person.avatarUrl}
        className={cn('size-6 shrink-0', deactivated && 'opacity-60')}
      />
      <span
        className={cn(
          'min-w-0 break-words whitespace-normal',
          deactivated && 'text-muted-foreground',
        )}
      >
        {withoutPatronymic(person.displayName)}
      </span>
      <UserDeactivatedBadge user={person} />
      {/* Исполнителя или участника сегодня нет — значок причины (#1097). */}
      <AbsenceBadge userId={person.id} />
      {onRemove ? (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`${ui.common.remove}: ${person.displayName}`}
          className="rounded p-0.5 text-muted-foreground opacity-0 transition-opacity group-hover/chip:opacity-100 hover:text-foreground focus-visible:opacity-100 max-md:opacity-100"
        >
          <X className="size-3" strokeWidth={1.75} />
        </button>
      ) : null}
    </span>
  );
}
