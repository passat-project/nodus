import type { CustomFieldKey, StepPeople } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { useCustomFieldDefinitions } from '../../../../../shared/custom-fields/queries.js';
import { PeopleField } from './people-field.js';

const KINDS = ['record', 'field', 'project_role', 'manager_of', 'users'] as const;
const NONE = '__none__';

function defaultPeople(kind: StepPeople['kind'], userFieldKey: CustomFieldKey | null): StepPeople {
  switch (kind) {
    case 'users':
      return { kind, userIds: [] };
    case 'field':
      return { kind, field: userFieldKey ?? ('cf.' as CustomFieldKey) };
    case 'record':
      return { kind, role: 'assignee' };
    case 'project_role':
      return { kind, role: 'manager' };
    case 'manager_of':
      return { kind, of: 'assignee' };
  }
}

/**
 * Откуда шаг берёт людей (#634): участник этой записи, поле «Сотрудник(и)»,
 * роль в проекте, руководитель или конкретные сотрудники — одной строкой
 * «вид → параметр». `allowNone` — «Не менять» (участники шага).
 */
export function StepPeopleEditor({
  value,
  readOnly,
  allowNone = false,
  ariaLabel,
  onChange,
}: {
  value: StepPeople | null;
  readOnly: boolean;
  allowNone?: boolean;
  ariaLabel: string;
  onChange: (people: StepPeople | null) => void;
}) {
  const s = ui.automation.steps;
  const userFields = (useCustomFieldDefinitions().data ?? []).filter(
    (definition) => definition.type === 'user' || definition.type === 'users',
  );
  const firstField = userFields[0] ? (`cf.${userFields[0].id}` as CustomFieldKey) : null;

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Select
        value={value?.kind ?? NONE}
        disabled={readOnly}
        onValueChange={(kind) =>
          onChange(kind === NONE ? null : defaultPeople(kind as StepPeople['kind'], firstField))
        }
      >
        <SelectTrigger className="w-56 min-w-0" aria-label={ariaLabel}>
          <SelectValue placeholder={s.peopleKindPlaceholder} />
        </SelectTrigger>
        <SelectContent position="popper" className="nokey">
          {allowNone ? <SelectItem value={NONE}>{s.peopleNone}</SelectItem> : null}
          {KINDS.map((kind) => (
            <SelectItem
              key={kind}
              value={kind}
              disabled={kind === 'field' && userFields.length === 0}
              title={kind === 'field' && userFields.length === 0 ? s.peopleNoUserFields : undefined}
            >
              {s.peopleKinds[kind]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {value?.kind === 'record' ? (
        <Select
          value={value.role}
          disabled={readOnly}
          onValueChange={(role) => onChange({ kind: 'record', role: role as typeof value.role })}
        >
          <SelectTrigger className="w-48 min-w-0" aria-label={s.peopleKinds.record}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" className="nokey">
            {(['assignee', 'creator', 'coexecutors', 'observers'] as const).map((role) => (
              <SelectItem key={role} value={role}>
                {s.recordRoles[role]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}

      {value?.kind === 'field' ? (
        <Select
          value={userFields.some((d) => `cf.${d.id}` === value.field) ? value.field : undefined}
          disabled={readOnly}
          onValueChange={(field) => onChange({ kind: 'field', field: field as CustomFieldKey })}
        >
          <SelectTrigger className="w-48 min-w-0" aria-label={s.peopleKinds.field}>
            <SelectValue placeholder={s.peopleFieldEmpty} />
          </SelectTrigger>
          <SelectContent position="popper" className="nokey">
            {userFields.map((definition) => (
              <SelectItem key={definition.id} value={`cf.${definition.id}`}>
                {definition.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}

      {value?.kind === 'project_role' ? (
        <Select
          value={value.role}
          disabled={readOnly}
          onValueChange={(role) =>
            onChange({ kind: 'project_role', role: role as typeof value.role })
          }
        >
          <SelectTrigger className="w-52 min-w-0" aria-label={s.peopleKinds.project_role}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" className="nokey">
            {(['manager', 'assistant', 'participant', 'observer'] as const).map((role) => (
              <SelectItem key={role} value={role}>
                {ui.automation.deciders.projectRole[role]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}

      {value?.kind === 'manager_of' ? (
        <Select
          value={value.of}
          disabled={readOnly}
          onValueChange={(of) =>
            onChange({ kind: 'manager_of', of: of === 'creator' ? 'creator' : 'assignee' })
          }
        >
          <SelectTrigger className="w-60 min-w-0" aria-label={s.peopleKinds.manager_of}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" className="nokey">
            <SelectItem value="assignee">{s.managerOf.assignee}</SelectItem>
            <SelectItem value="creator">{s.managerOf.creator}</SelectItem>
          </SelectContent>
        </Select>
      ) : null}

      {value?.kind === 'users' ? (
        <div className="w-72 min-w-0">
          <PeopleField
            selectedIds={value.userIds}
            placeholder={s.peopleUsersEmpty}
            ariaLabel={s.peopleKinds.users}
            disabled={readOnly}
            onToggle={(userId) => {
              const next = value.userIds.includes(userId)
                ? value.userIds.filter((id) => id !== userId)
                : [...value.userIds, userId];
              onChange({ kind: 'users', userIds: next });
            }}
          />
        </div>
      ) : null}
    </div>
  );
}
