import { Building2, Shield, User, X } from 'lucide-react';
import { ui, type ResourceAccessRule, type ResourceTypeAccess } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { SegmentedControl } from '../../../../shared/ui/segmented-control.js';

import { useDepartmentsList } from '../../../../shared/api/departments-list.js';
import { useRoles } from '../../../../shared/api/roles.js';
import { useActiveUsersList } from '../../../../shared/api/users-list.js';
import { PeoplePicker } from '../../../../shared/ui/people-picker.js';

/** Секция настройки одного правила доступа (`book` или `manageResources`). */
function AccessRuleSection({
  title,
  hint,
  rule,
  readOnly,
  onChange,
}: {
  title: string;
  hint: string;
  rule: ResourceAccessRule;
  readOnly: boolean;
  onChange: (next: ResourceAccessRule) => void;
}) {
  const t = ui.calendar.admin.access;
  const { data: roles = [] } = useRoles();
  const departments = useDepartmentsList();
  const { data: usersPage } = useActiveUsersList();
  const users = usersPage?.items ?? [];

  /** Переключает ID роли или отдела в массиве правила доступа. */
  const toggleId = (list: readonly string[], id: string): string[] =>
    list.includes(id) ? list.filter((x) => x !== id) : [...list, id];

  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
      <div className="flex flex-col gap-0.5">
        <h3 className="text-sm font-medium text-foreground">{title}</h3>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>

      <SegmentedControl<'all' | 'restricted'>
        value={rule.mode}
        disabled={readOnly}
        options={[
          { value: 'all', label: t.modeAll },
          { value: 'restricted', label: t.modeRestricted },
        ]}
        onChange={(mode) => onChange({ ...rule, mode })}
      />

      {rule.mode === 'restricted' ? (
        <div className="grid grid-cols-1 gap-4 pt-1 md:grid-cols-3">
          <div className="flex flex-col gap-2">
            <NodeLabel label={t.rolesLabel} count={rule.roleIds.length} />
            <div className="flex max-h-44 flex-col gap-1 overflow-y-auto rounded-lg border border-border p-2">
              {roles.map((role) => (
                <label
                  key={role.id}
                  className="flex items-center gap-2 rounded-md px-1.5 py-1 text-sm hover:bg-accent/50"
                >
                  <Checkbox
                    disabled={readOnly}
                    checked={rule.roleIds.includes(role.id)}
                    onCheckedChange={() =>
                      onChange({ ...rule, roleIds: toggleId(rule.roleIds, role.id) })
                    }
                  />
                  <Shield className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{role.name}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <NodeLabel label={t.departmentsLabel} count={rule.departmentIds.length} />
            <div className="flex max-h-44 flex-col gap-1 overflow-y-auto rounded-lg border border-border p-2">
              {departments.map((dep) => (
                <label
                  key={dep.id}
                  className="flex items-center gap-2 rounded-md px-1.5 py-1 text-sm hover:bg-accent/50"
                >
                  <Checkbox
                    disabled={readOnly}
                    checked={rule.departmentIds.includes(dep.id)}
                    onCheckedChange={() =>
                      onChange({
                        ...rule,
                        departmentIds: toggleId(rule.departmentIds, dep.id),
                      })
                    }
                  />
                  <Building2 className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{dep.name}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <NodeLabel label={t.usersLabel} count={rule.userIds.length} />
            <div className="flex flex-col gap-1.5">
              {!readOnly ? (
                <PeoplePicker
                  selectedIds={rule.userIds}
                  multiple
                  ariaLabel={t.usersLabel}
                  onToggle={(uid) => onChange({ ...rule, userIds: toggleId(rule.userIds, uid) })}
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="default"
                    className="w-full justify-start"
                  >
                    <User className="size-4" />
                    <span>{ui.common.add}</span>
                  </Button>
                </PeoplePicker>
              ) : null}
              <div className="flex max-h-36 flex-col gap-1 overflow-y-auto">
                {rule.userIds.map((uid) => {
                  const found = users.find((u) => u.id === uid);
                  return (
                    <div
                      key={uid}
                      className="flex items-center justify-between gap-2 rounded-lg border border-border px-2.5 py-1.5 text-sm"
                    >
                      <span className="min-w-0 truncate">{found?.displayName ?? uid}</span>
                      {!readOnly ? (
                        <button
                          type="button"
                          onClick={() =>
                            onChange({ ...rule, userIds: rule.userIds.filter((x) => x !== uid) })
                          }
                          aria-label={ui.common.remove}
                          className="text-muted-foreground hover:text-foreground"
                        >
                          <X className="size-3.5" />
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

/** Вкладка «Доступ» редактора типа ресурса (`Автоматизация → Ресурсы`, #470). */
export function ResourceTypeAccessPanel({
  access,
  readOnly,
  onChange,
}: {
  access: ResourceTypeAccess;
  readOnly: boolean;
  onChange: (next: ResourceTypeAccess) => void;
}) {
  const t = ui.calendar.admin.access;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-6">
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        <AccessRuleSection
          title={t.bookTitle}
          hint={t.bookHint}
          rule={access.book}
          readOnly={readOnly}
          onChange={(book) => onChange({ ...access, book })}
        />
        <AccessRuleSection
          title={t.manageTitle}
          hint={t.manageHint}
          rule={access.manageResources}
          readOnly={readOnly}
          onChange={(manageResources) => onChange({ ...access, manageResources })}
        />
        <p className="text-xs text-muted-foreground">{t.allAlwaysHint}</p>
      </div>
    </div>
  );
}
