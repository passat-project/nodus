import { X } from 'lucide-react';
import type { TransitionWindowFieldKey } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { Textarea } from '@nodus/ui/components/textarea';

import { useProjectsList } from '../../../api/projects-list.js';
import { useActiveUsersList } from '../../../api/users-list.js';
import { withoutPatronymic } from '../../../lib/format.js';
import { PeoplePicker } from '../../../ui/people-picker.js';
import { PersonAvatar } from '../../../ui/person-avatar.js';
import type { LetterWindowFields } from '../window-context.js';

/** Поля письма, которые окно перевода умеет дозаполнять (#463). */
export const LETTER_WINDOW_KEYS: ReadonlySet<string> = new Set([
  'resolution',
  'executor',
  'addressee',
  'project',
  'observers',
  'readers',
]);

const NO_PROJECT = '__none__';
const labels = ui.automation.requirableFields;

/** Подпись поля письма в окне — та же, что в настройке окна. */
export function letterFieldLabel(field: TransitionWindowFieldKey): string {
  return labels[field as keyof typeof labels] ?? field;
}

/**
 * Редакторы полей письма в окне перевода (#463): текст резолюции, один
 * человек (исполнитель письма, адресат), несколько (наблюдатели,
 * получатели ознакомления), проект. Значения — в `draft.fields.letter`;
 * сервер пишет их единым писателем реквизитов резолюции.
 */
export function LetterFieldEditor({
  field,
  value,
  editable,
  onChange,
}: {
  field: TransitionWindowFieldKey;
  value: LetterWindowFields;
  editable: boolean;
  onChange: (next: LetterWindowFields) => void;
}) {
  switch (field) {
    case 'resolution':
      return (
        <Textarea
          autoFocus
          value={value.resolution}
          disabled={!editable}
          maxLength={5000}
          onChange={(e) => onChange({ ...value, resolution: e.target.value })}
          aria-label={letterFieldLabel(field)}
          className="min-h-24 text-sm leading-relaxed [field-sizing:content]"
        />
      );
    case 'executor':
      return (
        <OnePerson
          label={letterFieldLabel(field)}
          userId={value.executorId}
          editable={editable}
          onChange={(executorId) => onChange({ ...value, executorId })}
        />
      );
    case 'addressee':
      return (
        <OnePerson
          label={letterFieldLabel(field)}
          userId={value.addresseeId}
          editable={editable}
          onChange={(addresseeId) => onChange({ ...value, addresseeId })}
        />
      );
    case 'observers':
      return (
        <ManyPeople
          label={letterFieldLabel(field)}
          userIds={value.observerIds}
          editable={editable}
          onChange={(observerIds) => onChange({ ...value, observerIds })}
        />
      );
    case 'readers':
      return (
        <ManyPeople
          label={letterFieldLabel(field)}
          userIds={value.readerIds}
          editable={editable}
          onChange={(readerIds) => onChange({ ...value, readerIds })}
        />
      );
    case 'project':
      return (
        <ProjectSelect
          projectId={value.projectId}
          editable={editable}
          onChange={(projectId) => onChange({ ...value, projectId })}
        />
      );
    default:
      return null;
  }
}

function OnePerson({
  label,
  userId,
  editable,
  onChange,
}: {
  label: string;
  userId: string | null;
  editable: boolean;
  onChange: (userId: string) => void;
}) {
  const { data } = useActiveUsersList();
  const current = userId ? data?.items.find((u) => u.id === userId) : undefined;
  return (
    <PeoplePicker selectedIds={userId ? [userId] : []} onToggle={onChange} ariaLabel={label}>
      <Button type="button" variant="outline" disabled={!editable} className="justify-start gap-2">
        {current ? (
          <>
            <PersonAvatar
              name={current.displayName}
              avatarUrl={current.avatarUrl}
              className="size-5"
            />
            {withoutPatronymic(current.displayName)}
          </>
        ) : (
          <span className="text-muted-foreground">{ui.common.notSet}</span>
        )}
      </Button>
    </PeoplePicker>
  );
}

function ManyPeople({
  label,
  userIds,
  editable,
  onChange,
}: {
  label: string;
  userIds: readonly string[];
  editable: boolean;
  onChange: (userIds: string[]) => void;
}) {
  const { data } = useActiveUsersList();
  const people = userIds.flatMap((id) => data?.items.find((u) => u.id === id) ?? []);
  const toggle = (id: string) =>
    onChange(userIds.includes(id) ? userIds.filter((x) => x !== id) : [...userIds, id]);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {people.map((person) => (
        <span
          key={person.id}
          className="flex h-7 items-center gap-1.5 rounded-lg bg-muted px-2 text-sm"
        >
          <PersonAvatar name={person.displayName} avatarUrl={person.avatarUrl} className="size-4" />
          {withoutPatronymic(person.displayName)}
          {editable ? (
            <button
              type="button"
              onClick={() => toggle(person.id)}
              aria-label={`${ui.common.remove} ${person.displayName}`}
              className="text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" strokeWidth={1.75} />
            </button>
          ) : null}
        </span>
      ))}
      {editable ? (
        <PeoplePicker selectedIds={userIds} onToggle={toggle} multiple ariaLabel={label}>
          <Button type="button" variant="outline" size="sm">
            {ui.common.add}
          </Button>
        </PeoplePicker>
      ) : null}
    </div>
  );
}

function ProjectSelect({
  projectId,
  editable,
  onChange,
}: {
  projectId: string | null;
  editable: boolean;
  onChange: (projectId: string | null) => void;
}) {
  const { data } = useProjectsList();
  return (
    <Select
      value={projectId ?? NO_PROJECT}
      disabled={!editable}
      onValueChange={(value) => onChange(value === NO_PROJECT ? null : value)}
    >
      <SelectTrigger className="w-full min-w-0" aria-label={letterFieldLabel('project')}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" className="nokey max-h-72">
        <SelectItem value={NO_PROJECT}>{ui.common.notSet}</SelectItem>
        {(data?.items ?? []).map((project) => (
          <SelectItem key={project.id} value={project.id}>
            {project.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
