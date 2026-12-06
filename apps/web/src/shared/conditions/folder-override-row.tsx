import { CONDITION_LIMITS, ui, type GateOverridePolicy } from '@nodus/contracts';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { PanelField, SwitchRow } from '../ui/panel/panel-kit.js';
import { PeopleField } from '../ui/people-field.js';
import { PhraseRow } from './condition-phrase.js';

const PROJECT_ROLES = ['manager', 'assistant', 'participant', 'observer'] as const;
const NO_ROLE = '__none__';

/** Строка настройки обхода проверки действия папки (запрет или допуск сотрудников/роли). */
export function FolderOverrideRow({
  policy,
  readOnly,
  onChange,
}: {
  policy: GateOverridePolicy;
  readOnly: boolean;
  onChange: (patch: Partial<GateOverridePolicy>) => void;
}) {
  const t = ui.automation.condition;
  const forbidden = policy.mode === 'forbidden';
  return (
    <PhraseRow label={ui.automation.settings.rowOverride}>
      <div className="flex w-full min-w-0 flex-col gap-3 pt-1">
        <SwitchRow
          title={t.overrideForbidden}
          hint={forbidden ? t.overrideForbiddenHint : t.overrideDefaultHint}
          checked={forbidden}
          disabled={readOnly}
          onChange={(checked) =>
            onChange({
              mode: checked ? 'forbidden' : 'default',
              extraUserIds: checked ? [] : policy.extraUserIds,
              ...(checked ? { projectRole: undefined } : {}),
            })
          }
        />
        {forbidden ? null : (
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_14rem] gap-3">
            <PanelField label={t.overrideUsers}>
              <PeopleField
                selectedIds={policy.extraUserIds}
                placeholder={t.overrideUsersEmpty}
                ariaLabel={t.overrideUsers}
                disabled={readOnly}
                onToggle={(userId) =>
                  onChange({
                    extraUserIds: policy.extraUserIds.includes(userId)
                      ? policy.extraUserIds.filter((id) => id !== userId)
                      : [...policy.extraUserIds, userId].slice(0, CONDITION_LIMITS.overrideUsers),
                  })
                }
              />
            </PanelField>
            <PanelField label={t.overrideRole}>
              <Select
                value={policy.projectRole ?? NO_ROLE}
                disabled={readOnly}
                onValueChange={(value) =>
                  onChange({
                    projectRole:
                      value === NO_ROLE ? undefined : (value as (typeof PROJECT_ROLES)[number]),
                  })
                }
              >
                <SelectTrigger className="h-8 w-full min-w-0 text-sm" aria-label={t.overrideRole}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value={NO_ROLE}>{t.overrideNoRole}</SelectItem>
                  {PROJECT_ROLES.map((role) => (
                    <SelectItem key={role} value={role}>
                      {ui.automation.deciders.projectRole[role]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </PanelField>
          </div>
        )}
      </div>
    </PhraseRow>
  );
}
