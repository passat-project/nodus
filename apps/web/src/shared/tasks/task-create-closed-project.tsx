import { useState, type FormEvent } from 'react';
import type { CustomFieldDefinition, CustomFieldRef } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useProjectMemberIds, useProjectsList } from '../api/projects-list.js';
import { useActiveUsersList } from '../api/users-list.js';
import { CustomFieldEditor } from '../custom-fields/value-editor.js';
import { FormUnsavedCloseDialog } from '../forms/form-stepper.js';
import { withoutPatronymic } from '../lib/format.js';
import { PeoplePicker, type PeoplePickerProjectContext } from '../ui/people-picker.js';
import { PersonAvatar } from '../ui/person-avatar.js';
import { ExternalInviteConfirmDialog } from './external-invite-confirm-dialog.js';
import type { CreateFailure } from './task-create-errors.js';
import { useTaskCreateSecretFix } from './task-create-secret-fix.js';
import { taskCreateSubmit } from './task-create-submit.js';

/**
 * Контекст закрытого проекта для окна создания задачи (#1794):
 * - загружает множество участников выбранного закрытого проекта для секций пикера;
 * - вычисляет список выбранных в форме сотрудников вне этого проекта и название
 *   проекта, чтобы показать отдельное окно подтверждения при нажатии «Создать».
 */
export function useTaskCreateClosedProject(
  projectId: string | undefined,
  values: Readonly<Record<string, unknown>>,
): {
  projectContext: PeoplePickerProjectContext | null;
  externalNames: string[];
  hasExternal: boolean;
  isMembersLoading: boolean;
  projectName: string;
} {
  const { data: projects } = useProjectsList({ enabled: Boolean(projectId) });
  const project = projectId ? projects?.items.find((entry) => entry.id === projectId) : undefined;
  const isSecret = project?.visibility === 'secret';
  const { memberIds, isLoading: membersLoading } = useProjectMemberIds(
    projectId,
    Boolean(isSecret),
  );
  // Грузим справочник параллельно с составом проекта (без водопада, #1794).
  const { data: users } = useActiveUsersList({ enabled: Boolean(isSecret) });

  const pickedIds = new Set<string>();
  if (typeof values.assignee === 'string' && values.assignee) pickedIds.add(values.assignee);
  if (Array.isArray(values.coexecutors)) {
    for (const id of values.coexecutors) if (typeof id === 'string') pickedIds.add(id);
  }
  if (Array.isArray(values.observers)) {
    for (const id of values.observers) if (typeof id === 'string') pickedIds.add(id);
  }

  if (!isSecret) {
    return {
      projectContext: null,
      externalNames: [],
      hasExternal: false,
      isMembersLoading: false,
      projectName: '',
    };
  }
  if (!memberIds) {
    return {
      projectContext: null,
      externalNames: [],
      hasExternal: false,
      isMembersLoading: membersLoading && pickedIds.size > 0,
      projectName: project.name,
    };
  }

  const externalIds = [...pickedIds].filter((id) => !memberIds.has(id));
  const usersById = new Map((users?.items ?? []).map((u) => [u.id, u.displayName]));
  const externalNames = externalIds.map((id) => {
    const raw = usersById.get(id);
    return raw ? withoutPatronymic(raw) : ui.tasks.pickerOutsideProject;
  });

  return {
    projectContext: { visibility: 'secret', memberIds },
    externalNames,
    hasExternal: externalIds.length > 0,
    isMembersLoading: false,
    projectName: project.name,
  };
}

/** Объединённый хук отправки формы и защит окна создания задачи (#674, #1794):
 *  - сборка и отправка формы (`taskCreateSubmit`);
 *  - окно подтверждения при привлечении внешних сотрудников в закрытый проект;
 *  - авто-добавление в участники при старой ошибке состава (`fixable`);
 *  - окно подтверждения закрытия с несохранённым черновиком. */
export function useTaskCreateGuards(
  args: Parameters<typeof taskCreateSubmit>[0] & {
    projectId: string | undefined;
    failure: CreateFailure | null;
    closeConfirm: boolean;
    setCloseConfirm: (open: boolean) => void;
  },
) {
  const { submit, retryCreate, editDraft } = taskCreateSubmit(args);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const closed = useTaskCreateClosedProject(args.projectId, args.draft.values);
  const secretFix = useTaskCreateSecretFix({
    failure: args.failure,
    create: args.create,
    retryCreate,
  });
  const guardedSubmit = (event: FormEvent) => {
    // Пока состав закрытого проекта ещё загружается — не даём обойти диалог подтверждения (#1794).
    if (closed.isMembersLoading) {
      event.preventDefault();
      return;
    }
    if (closed.hasExternal && args.canSubmit) {
      event.preventDefault();
      setConfirmOpen(true);
      return;
    }
    submit(event);
  };
  const dialogs = (
    <>
      <FormUnsavedCloseDialog
        open={args.closeConfirm}
        onStay={() => args.setCloseConfirm(false)}
        onDiscard={() => {
          args.setCloseConfirm(false);
          args.onClose();
        }}
      />
      <ExternalInviteConfirmDialog
        open={confirmOpen}
        names={closed.externalNames}
        projectName={closed.projectName}
        confirmLabel={ui.tasks.externalInviteCreateConfirm}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => {
          setConfirmOpen(false);
          submit({ preventDefault: () => undefined } as FormEvent);
        }}
      />
    </>
  );
  return {
    ...secretFix,
    editDraft,
    projectContext: closed.projectContext,
    confirmOpen,
    guardedSubmit,
    dialogs,
  };
}

/** Выбор ответственного в закрытом проекте с секциями «Участники проекта / Другие сотрудники» (#1794). */
export function ClosedProjectAssigneePicker({
  currentId,
  invalid,
  label,
  projectContext,
  onChange,
}: {
  currentId: string | undefined;
  invalid: boolean;
  label: string;
  projectContext: PeoplePickerProjectContext;
  onChange: (value: unknown) => void;
}) {
  const { data: users } = useActiveUsersList();
  const current = (users?.items ?? []).find((user) => user.id === currentId);
  return (
    <PeoplePicker
      selectedIds={currentId ? [currentId] : []}
      projectContext={projectContext}
      ariaLabel={label}
      onToggle={(id) => onChange(id === currentId ? null : id)}
      width="field"
    >
      <button
        type="button"
        aria-label={label}
        className={cn(
          'flex h-8 w-full min-w-0 items-center gap-2 rounded-lg border border-input bg-transparent px-2 text-left text-sm transition-colors hover:bg-accent/40',
          invalid && 'border-danger',
        )}
      >
        {current ? (
          <>
            <PersonAvatar
              name={current.displayName}
              avatarUrl={current.avatarUrl ?? null}
              className="size-5 shrink-0"
            />
            <span className="min-w-0 flex-1 truncate">{current.displayName}</span>
          </>
        ) : (
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {ui.common.notSet}
          </span>
        )}
      </button>
    </PeoplePicker>
  );
}

/** Обёртка редактора атрибута в окне создания (#1616): вынесена из `task-create-fields.tsx` ради I5. */
export function CustomFieldSlotEditor({
  definition,
  value,
  invalid,
  minDate,
  onChange,
}: {
  definition: CustomFieldDefinition;
  value: unknown;
  invalid: boolean;
  minDate?: string;
  onChange: (value: unknown) => void;
}) {
  const [pickedRefs, setPickedRefs] = useState<CustomFieldRef[]>([]);
  const mergedRefs = [...(definition.defaultRefs ?? []), ...pickedRefs];
  return (
    <div className={cn('min-w-0', invalid && 'rounded-lg ring-1 ring-danger')}>
      <CustomFieldEditor
        definition={definition}
        value={value as never}
        refs={mergedRefs}
        variant="form"
        minDate={minDate}
        onCommit={(next, refs) => {
          if (refs && refs.length > 0) {
            setPickedRefs((prev) => [
              ...new Map([...prev, ...refs].map((r) => [r.id, r])).values(),
            ]);
          }
          onChange(next);
        }}
      />
    </div>
  );
}
