import {
  customFieldKey,
  ui,
  type CustomFieldDefinition,
  type FolderActionDecider,
  type ProjectRole,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeLabel } from '@nodus/ui/components/node-label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { Shield, Trash2, UserCheck, Users } from 'lucide-react';

import { AddRuleMenu } from '../../../../shared/conditions/condition-phrase.js';
import { PeopleField } from '../../../../shared/ui/people-field.js';

/**
 * Раздел «Кто может нажать» центрального окна действия папки (#865):
 * выполнен в единой грамматике `ElementSettingsDialog` — карточки тоном
 * `bg-muted/50` без рамок-в-рамке, единые контролы `h-8 text-sm`, добавление
 * через `AddRuleMenu` снизу.
 */
export function NodeKindActionDecidersSection({
  deciders,
  canSetup,
  roles,
  nodeFields = [],
  onChange,
}: {
  deciders: readonly FolderActionDecider[];
  canSetup: boolean;
  roles: readonly { id: string; name: string }[];
  nodeFields?: readonly CustomFieldDefinition[];
  onChange: (next: FolderActionDecider[]) => void;
}) {
  const s = ui.nodeKinds.actions;
  const userFields = nodeFields.filter((f) => f.type === 'user');

  function addDecider(
    kind: 'project_role' | 'project_viewers' | 'portal_role' | 'employees' | 'field',
  ) {
    const next: FolderActionDecider =
      kind === 'project_viewers'
        ? { kind: 'project_viewers' }
        : kind === 'portal_role'
          ? { kind: 'portal_role', roleId: roles[0]?.id ?? '' }
          : kind === 'employees'
            ? { kind: 'employees', userIds: [] }
            : kind === 'field'
              ? { kind: 'field', field: customFieldKey(userFields[0]?.id ?? '') }
              : { kind: 'project_role', role: 'manager' };
    onChange([...deciders, next]);
  }

  function updateAt(index: number, next: FolderActionDecider) {
    onChange(deciders.map((item, i) => (i === index ? next : item)));
  }

  function kindLabel(kind: FolderActionDecider['kind']): string {
    switch (kind) {
      case 'project_role':
        return s.deciderProjectRole;
      case 'portal_role':
        return s.deciderPortalRole;
      case 'project_viewers':
        return s.deciderProjectViewers;
      case 'employees':
        return s.deciderEmployees;
      case 'field':
        return s.deciderField;
      case 'permission':
        return s.deciderPermission;
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {deciders.length === 0 ? (
        <p className="text-sm text-muted-foreground">{s.decidersEmptyHint}</p>
      ) : null}

      {deciders.map((decider, idx) => (
        <section
          key={`${decider.kind}:${idx}`}
          className="flex min-w-0 flex-col gap-3 rounded-xl bg-muted/50 p-4"
        >
          <div className="flex h-7 items-center justify-between gap-2">
            <NodeLabel label={kindLabel(decider.kind)} />
            {canSetup ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground hover:text-danger"
                aria-label={ui.automation.settings.removeRule}
                onClick={() => onChange(deciders.filter((_, i) => i !== idx))}
              >
                <Trash2 className="size-3.5" />
              </Button>
            ) : null}
          </div>

          {decider.kind === 'project_role' ? (
            <Select
              value={decider.role}
              disabled={!canSetup}
              onValueChange={(role) =>
                updateAt(idx, { kind: 'project_role', role: role as ProjectRole })
              }
            >
              <SelectTrigger className="h-8 w-full text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectItem value="manager">{s.roleManager}</SelectItem>
                <SelectItem value="assistant">{s.roleAssistant}</SelectItem>
                <SelectItem value="participant">{s.roleParticipant}</SelectItem>
                <SelectItem value="observer">{s.roleObserver}</SelectItem>
              </SelectContent>
            </Select>
          ) : decider.kind === 'portal_role' ? (
            <Select
              value={decider.roleId}
              disabled={!canSetup}
              onValueChange={(roleId) => updateAt(idx, { kind: 'portal_role', roleId })}
            >
              <SelectTrigger className="h-8 w-full text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {roles.map((r) => (
                  <SelectItem key={r.id} value={r.id}>
                    {r.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : decider.kind === 'employees' ? (
            <div className="flex flex-col gap-1">
              <PeopleField
                selectedIds={decider.userIds}
                placeholder={ui.automation.condition.overrideUsersEmpty}
                ariaLabel={s.deciderEmployees}
                disabled={!canSetup}
                onToggle={(userId) =>
                  updateAt(idx, {
                    kind: 'employees',
                    userIds: decider.userIds.includes(userId)
                      ? decider.userIds.filter((id) => id !== userId)
                      : [...decider.userIds, userId],
                  })
                }
              />
              {decider.userIds.length === 0 ? (
                <p role="alert" className="text-xs text-danger">
                  {ui.automation.condition.overrideUsersEmpty}
                </p>
              ) : null}
            </div>
          ) : decider.kind === 'field' ? (
            <Select
              value={decider.field}
              disabled={!canSetup}
              onValueChange={(field) =>
                updateAt(idx, { kind: 'field', field: field as typeof decider.field })
              }
            >
              <SelectTrigger className="h-8 w-full text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {userFields.map((f) => (
                  <SelectItem key={f.id} value={customFieldKey(f.id)}>
                    {f.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <p className="text-sm text-muted-foreground">{s.deciderProjectViewers}</p>
          )}
        </section>
      ))}

      {canSetup ? (
        <div>
          <AddRuleMenu
            label={s.addDecider}
            items={[
              {
                id: 'project_role',
                label: s.deciderProjectRole,
                icon: Shield,
                onSelect: () => addDecider('project_role'),
              },
              {
                id: 'project_viewers',
                label: s.deciderProjectViewers,
                icon: Users,
                onSelect: () => addDecider('project_viewers'),
              },
              ...(roles.length > 0
                ? [
                    {
                      id: 'portal_role',
                      label: s.deciderPortalRole,
                      icon: UserCheck,
                      onSelect: () => addDecider('portal_role'),
                    },
                  ]
                : []),
              {
                id: 'employees',
                label: s.deciderEmployees,
                icon: Users,
                onSelect: () => addDecider('employees'),
              },
              ...(userFields.length > 0
                ? [
                    {
                      id: 'field',
                      label: s.deciderField,
                      icon: UserCheck,
                      onSelect: () => addDecider('field'),
                    },
                  ]
                : []),
            ]}
          />
        </div>
      ) : null}
    </div>
  );
}
