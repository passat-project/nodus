import { ui, type RegistryAccess, type RegistryAccessRule } from '@nodus/contracts';
import { Checkbox } from '@nodus/ui/components/checkbox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { useDepartmentsList } from '../../../../shared/api/departments-list.js';
import { useRoles } from '../../../../shared/api/roles.js';
import { useActiveUsersList } from '../../../../shared/api/users-list.js';

type AccessActionKey = keyof RegistryAccess;

interface RegistryAccessEditorProps {
  access: RegistryAccess;
  appendOnly: boolean;
  onChange: (next: RegistryAccess) => void;
}

const ACTION_ROWS: { key: AccessActionKey; label: () => string }[] = [
  { key: 'view', label: () => ui.registries.access.view },
  { key: 'create', label: () => ui.registries.access.create },
  { key: 'edit', label: () => ui.registries.access.edit },
  { key: 'void', label: () => ui.registries.access.void },
];

/** Переключатель id в массиве правила доступа (роли/подразделения/сотрудники). */
function toggleId(ids: readonly string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((v) => v !== id) : [...ids, id];
}

/**
 * Редактор матрицы прав доступа реестра (#636):
 * 4 операции (`view` / `create` / `edit` / `void`), для каждой — режим
 * «Все сотрудники» или выбор ролей, подразделений и конкретных сотрудников.
 * В режиме `appendOnly` строка `edit` отображается отключённой.
 */
export function RegistryAccessEditor({ access, appendOnly, onChange }: RegistryAccessEditorProps) {
  const { data: roles = [] } = useRoles();
  const departments = useDepartmentsList();
  const { data: usersPage } = useActiveUsersList();
  const users = usersPage?.items ?? [];

  const updateRule = (key: AccessActionKey, patch: Partial<RegistryAccessRule>) => {
    onChange({
      ...access,
      [key]: {
        ...access[key],
        ...patch,
      },
    });
  };

  return (
    <div className="flex flex-col gap-3">
      {ACTION_ROWS.map(({ key, label }) => {
        const rule = access[key];
        const disabledEdit = key === 'edit' && appendOnly;
        return (
          <div
            key={key}
            className="flex flex-col gap-2.5 rounded-lg border border-border/70 bg-card p-3"
          >
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-semibold text-foreground">{label()}</span>
              {disabledEdit ? (
                <span className="text-xs text-muted-foreground">
                  {ui.registries.access.editDisabledAppendOnly}
                </span>
              ) : (
                <Select
                  value={rule.mode}
                  onValueChange={(mode) =>
                    updateRule(key, { mode: mode as RegistryAccessRule['mode'] })
                  }
                >
                  <SelectTrigger className="h-8 w-64 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectItem value="all">{ui.registries.access.modeAll}</SelectItem>
                    <SelectItem value="restricted">
                      {ui.registries.access.modeRestricted}
                    </SelectItem>
                  </SelectContent>
                </Select>
              )}
            </div>

            {!disabledEdit && rule.mode === 'restricted' ? (
              <div className="grid grid-cols-1 gap-3 border-t border-border/50 pt-2.5 sm:grid-cols-3">
                <TargetChecklist
                  title={ui.registries.access.roles}
                  items={roles.map((r) => ({ id: r.id, name: r.name }))}
                  selected={rule.roleIds}
                  onToggle={(id) => updateRule(key, { roleIds: toggleId(rule.roleIds, id) })}
                />
                <TargetChecklist
                  title={ui.registries.access.departments}
                  items={departments.map((d) => ({ id: d.id, name: d.name }))}
                  selected={rule.departmentIds}
                  onToggle={(id) =>
                    updateRule(key, { departmentIds: toggleId(rule.departmentIds, id) })
                  }
                />
                <TargetChecklist
                  title={ui.registries.access.users}
                  items={users.map((u) => ({ id: u.id, name: u.displayName }))}
                  selected={rule.userIds}
                  onToggle={(id) => updateRule(key, { userIds: toggleId(rule.userIds, id) })}
                />
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function TargetChecklist({
  title,
  items,
  selected,
  onToggle,
}: {
  title: string;
  items: { id: string; name: string }[];
  selected: readonly string[];
  onToggle: (id: string) => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[11px] font-medium text-muted-foreground">
        {title} ({selected.length})
      </span>
      <div className="flex max-h-36 flex-col gap-1 overflow-y-auto rounded-md border border-border/50 bg-muted/20 p-1.5">
        {items.length === 0 ? (
          <span className="px-1 py-1 text-xs text-muted-foreground">—</span>
        ) : (
          items.map((item) => (
            <label
              key={item.id}
              className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-xs hover:bg-accent/50"
            >
              <Checkbox
                checked={selected.includes(item.id)}
                onCheckedChange={() => onToggle(item.id)}
              />
              <span className="truncate">{item.name}</span>
            </label>
          ))
        )}
      </div>
    </div>
  );
}
