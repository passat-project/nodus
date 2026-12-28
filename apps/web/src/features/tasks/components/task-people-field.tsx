/* eslint-disable nodus-internal/max-lines-warn -- пикеры ответственного и участников задачи с подтверждением внешних и делегированием (#1794, #1961) */
import { Plus, X } from 'lucide-react';
import { useRef, useState } from 'react';
import type {
  TaskDetail,
  TaskFieldLock,
  TaskParticipantRole,
  UserListItem,
  UserRef,
} from '@nodus/contracts';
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
    user?: UserRef;
  } | null>(null);
  /** Защита от двойного клика по крестику удаления участника: синхронный Set отсекает
   *  второй клик в том же кадре до завершения `onMutate` и не шлёт повторный `DELETE` (#1968). */
  const removingIdsRef = useRef(new Set<string>());
  const [removingIds, setRemovingIds] = useState<ReadonlySet<string>>(() => new Set());

  /** Снимает участника с защитой от повторного клика по `userId`. */
  function commitRemove(userId: string) {
    if (removingIdsRef.current.has(userId)) return;
    request((reason) => {
      if (removingIdsRef.current.has(userId)) return;
      removingIdsRef.current.add(userId);
      setRemovingIds(new Set(removingIdsRef.current));
      remove.mutate(
        { userId, ...(reason ? { lockReason: reason } : {}) },
        {
          onSettled: () => {
            removingIdsRef.current.delete(userId);
            setRemovingIds(new Set(removingIdsRef.current));
          },
        },
      );
    });
  }

  /** Добавляет или снимает участника задачи с учётом замка поля. */
  function commitToggle(userId: string, displayName?: string, exists = false, user?: UserRef) {
    if (exists) {
      commitRemove(userId);
      return;
    }
    request((reason) => {
      add.mutate({
        userId,
        role,
        ...(displayName ? { userName: displayName } : {}),
        ...(user ? { user } : {}),
        ...(reason ? { lockReason: reason } : {}),
      });
    });
  }

  function toggle(userId: string, user?: UserListItem) {
    const exists = people.some((p) => p.id === userId);
    const userRef: UserRef | undefined =
      user && 'id' in user && 'avatarUrl' in user
        ? {
            id: user.id,
            displayName: user.displayName,
            avatarUrl: user.avatarUrl,
            status: user.status,
          }
        : undefined;
    if (!exists && projectContext && !projectContext.memberIds.has(userId)) {
      // Закрываем пикер до открытия модального подтверждения — без наложения двух слоёв Radix (#1794).
      setPickerOpen(false);
      setPendingExternal({
        userId,
        displayName: user?.displayName ?? userId,
        user: userRef,
      });
      return;
    }
    commitToggle(userId, user?.displayName, exists, userRef);
  }

  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
      {people.length === 0 && !canManage ? ui.common.notSet : null}
      {people.map((p) => (
        <PersonChip
          key={p.id}
          person={p}
          removing={removingIds.has(p.id)}
          onRemove={
            canManage || (role === 'observer' && p.id === meId)
              ? () => commitRemove(p.id)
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
            commitToggle(next.userId, next.displayName, false, next.user);
          }}
        />
      ) : null}
    </span>
  );
}

/** Ответственный: имя — триггер смены (право `canDelegate`, #1961). Когда меняет
 *  сам ответственный (не постановщик), он автоматически остаётся в наблюдателях.
 *  В закрытом проекте показывает секции пикера и просит подтверждение для внешних (#1794). */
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
  const canDelegate = task.access.canDelegate && editable;
  const isAccessibleClosedProject =
    task.project?.visibility === 'secret' && task.project.accessible !== false;
  const { memberIds } = useProjectMemberIds(
    task.project?.id,
    isAccessibleClosedProject && canDelegate,
  );
  const projectContext: PeoplePickerProjectContext | null =
    isAccessibleClosedProject && memberIds ? { visibility: 'secret', memberIds } : null;
  const [pendingExternal, setPendingExternal] = useState<{
    userId: string;
    displayName: string;
    user?: UserRef;
  } | null>(null);
  const current = task.assignee ? <PersonChip person={task.assignee} /> : ui.common.notSet;
  if (!canDelegate) return <>{current}</>;

  /** Назначает нового ответственного с учётом замка поля и оптимистичного UserRef (I4, #1968). */
  function commitAssignee(userId: string, displayName?: string, user?: UserRef) {
    request((reason) =>
      setAssignee.mutate({
        assigneeId: userId,
        ...(displayName ? { userName: displayName } : {}),
        ...(user ? { user } : {}),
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
          const userRef: UserRef | undefined =
            user && 'id' in user && 'avatarUrl' in user
              ? {
                  id: user.id,
                  displayName: user.displayName,
                  avatarUrl: user.avatarUrl,
                  status: user.status,
                }
              : undefined;
          if (projectContext && !projectContext.memberIds.has(userId)) {
            setPendingExternal({
              userId,
              displayName: user?.displayName ?? userId,
              user: userRef,
            });
            return;
          }
          commitAssignee(userId, user?.displayName, userRef);
        }}
        ariaLabel={ui.tasks.assignee}
        width="inline"
        footer={
          task.access.delegateAsObserver ? (
            <p className="px-2 py-1 text-xs text-muted-foreground">
              {ui.tasks.delegateObserverHint}
            </p>
          ) : undefined
        }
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
            commitAssignee(next.userId, next.displayName, next.user);
          }}
        />
      ) : null}
    </>
  );
}

function PersonChip({
  person,
  onRemove,
  removing = false,
}: {
  person: UserRef;
  onRemove?: () => void;
  removing?: boolean;
}) {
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
          disabled={removing}
          onClick={onRemove}
          aria-label={`${ui.common.remove}: ${person.displayName}`}
          className="rounded p-0.5 text-muted-foreground opacity-0 transition-opacity group-hover/chip:opacity-100 hover:text-foreground focus-visible:opacity-100 disabled:pointer-events-none disabled:opacity-40 max-md:opacity-100"
        >
          <X className="size-3" strokeWidth={1.75} />
        </button>
      ) : null}
    </span>
  );
}
