import { Building2, Globe, Shield, ShieldCheck, X } from 'lucide-react';
import { useMemo } from 'react';
import { ui, type RegistryAccess } from '@nodus/contracts';

import { useDepartmentsList } from '../../../../shared/api/departments-list.js';
import { useRoles } from '../../../../shared/api/roles.js';
import { useUsersList } from '../../../../shared/api/users-list.js';
import { withoutPatronymic } from '../../../../shared/lib/format.js';
import { PersonAvatar } from '../../../../shared/ui/person-avatar.js';
import { UserDeactivatedBadge } from '../../../../shared/ui/user-deactivated-badge.js';
import { RegistryAccessAddPopover } from './registry-access-add-popover.js';
import { RegistryAccessLevelPopover } from './registry-access-level-popover.js';
import {
  applyEveryoneFlags,
  applySubjectFlags,
  defaultPresetForNewSubject,
  describeEveryoneHint,
  extractAccessSubjects,
  getEveryoneFlags,
  isEveryoneFullAccess,
  presetToFlags,
  removeAccessSubject,
  type AccessSubjectEntry,
  type AccessSubjectKind,
} from './registry-access-model.js';

interface RegistryAccessEditorProps {
  access: RegistryAccess;
  onChange: (next: RegistryAccess) => void;
}

/**
 * Редактор прав доступа реестра (#636) по паттерну «Общий доступ + список особых прав»
 * (Notion / Google Drive / Airtable): без громоздких чекбокс-простыней на все 170 сотрудников.
 * 1. Вверху — базовый уровень для всех сотрудников компании.
 * 2. Ниже — только те роли, подразделения и сотрудники, которым выданы отдельные права,
 *    плюс единая кнопка «+ Добавить» с поиском по трём вкладкам.
 */
export function RegistryAccessEditor({ access, onChange }: RegistryAccessEditorProps) {
  const { data: rolesData } = useRoles();
  const roles = useMemo(() => rolesData ?? [], [rolesData]);
  const departments = useDepartmentsList();
  const { data: usersPage } = useUsersList();
  const users = useMemo(() => usersPage?.items ?? [], [usersPage?.items]);
  const activeUsers = useMemo(() => users.filter((u) => u.status === 'active'), [users]);
  const t = ui.registries.access;

  const everyoneFlags = useMemo(() => getEveryoneFlags(access), [access]);
  const everyoneFull = isEveryoneFullAccess(everyoneFlags);
  const subjects = useMemo(() => extractAccessSubjects(access), [access]);
  const existingKeys = useMemo(
    () => new Set(subjects.map((entry) => `${entry.kind}:${entry.id}`)),
    [subjects],
  );

  const roleById = useMemo(() => new Map(roles.map((r) => [r.id, r])), [roles]);
  const departmentById = useMemo(() => new Map(departments.map((d) => [d.id, d])), [departments]);
  const userById = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);

  /** Добавляет роль, подразделение или сотрудника со стартовым уровнем выше общего доступа. */
  const handleAddSubject = (kind: AccessSubjectKind, id: string) => {
    const preset = defaultPresetForNewSubject(everyoneFlags);
    onChange(applySubjectFlags(access, kind, id, presetToFlags(preset)));
  };

  /** Резолвит отображаемые название, подпись и аватар для строки списка особых прав. */
  const resolveSubjectMeta = (entry: AccessSubjectEntry) => {
    if (entry.kind === 'role') {
      const role = roleById.get(entry.id);
      return {
        title: role?.name ?? entry.id,
        subtitle: t.subjectKinds.role,
        avatar: (
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
            <Shield className="size-4" strokeWidth={1.75} />
          </span>
        ),
      };
    }
    if (entry.kind === 'department') {
      const dep = departmentById.get(entry.id);
      return {
        title: dep?.name ?? entry.id,
        subtitle: t.subjectKinds.department,
        avatar: (
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <Building2 className="size-4" strokeWidth={1.75} />
          </span>
        ),
      };
    }
    const user = userById.get(entry.id);
    const displayName = user ? withoutPatronymic(user.displayName) : entry.id;
    return {
      title: displayName,
      subtitle: user?.positionName || t.subjectKinds.user,
      status: user?.status,
      avatar: (
        <PersonAvatar
          name={user?.displayName ?? entry.id}
          avatarUrl={user?.avatarUrl}
          className="size-8 shrink-0"
          decorative
        />
      ),
    };
  };

  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-2">
        <h3 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
          {t.generalSection}
        </h3>
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-3.5 py-2.5">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <Globe className="size-4" strokeWidth={1.75} />
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-foreground">{t.everyoneTitle}</p>
              <p className="truncate text-xs text-muted-foreground">
                {describeEveryoneHint(everyoneFlags)}
              </p>
            </div>
          </div>

          <RegistryAccessLevelPopover
            flags={everyoneFlags}
            isEveryone
            ariaLabel={t.everyoneTitle}
            onSelectPreset={(preset) => onChange(applyEveryoneFlags(access, presetToFlags(preset)))}
            onToggleAction={(action, enabled) =>
              onChange(applyEveryoneFlags(access, { ...everyoneFlags, [action]: enabled }, action))
            }
          />
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
            {t.grantsSection}
            {subjects.length > 0 ? (
              <span className="ml-1.5 font-normal text-muted-foreground/80">{subjects.length}</span>
            ) : null}
          </h3>
          {!everyoneFull ? (
            <RegistryAccessAddPopover
              roles={roles}
              departments={departments}
              users={activeUsers}
              existingKeys={existingKeys}
              onAdd={handleAddSubject}
            />
          ) : null}
        </div>

        <div className="overflow-hidden rounded-lg border border-border bg-card">
          {everyoneFull ? (
            <p className="px-4 py-6 text-center text-xs text-muted-foreground">
              {t.coveredByEveryone}
            </p>
          ) : subjects.length === 0 ? (
            <div className="flex flex-col items-center gap-1 px-4 py-7 text-center">
              <p className="text-xs font-medium text-foreground">{t.emptyGrants}</p>
              <p className="max-w-sm text-xs text-muted-foreground">{t.emptyGrantsHint}</p>
            </div>
          ) : (
            <ul className="divide-y divide-border/70">
              {subjects.map((entry) => {
                const meta = resolveSubjectMeta(entry);
                return (
                  <li
                    key={`${entry.kind}:${entry.id}`}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      {meta.avatar}
                      <div className="min-w-0">
                        <p className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-foreground">
                          <span className="truncate">{meta.title}</span>
                          <UserDeactivatedBadge status={meta.status} />
                        </p>
                        <p className="truncate text-xs text-muted-foreground">{meta.subtitle}</p>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <RegistryAccessLevelPopover
                        flags={entry.effectiveFlags}
                        inheritedFlags={everyoneFlags}
                        ariaLabel={meta.title}
                        onSelectPreset={(preset) =>
                          onChange(
                            applySubjectFlags(access, entry.kind, entry.id, presetToFlags(preset)),
                          )
                        }
                        onToggleAction={(action, enabled) =>
                          onChange(
                            applySubjectFlags(
                              access,
                              entry.kind,
                              entry.id,
                              { ...entry.effectiveFlags, [action]: enabled },
                              action,
                            ),
                          )
                        }
                        onRemove={() => onChange(removeAccessSubject(access, entry.kind, entry.id))}
                      />
                      <button
                        type="button"
                        aria-label={`${t.removeGrant}: ${meta.title}`}
                        title={t.removeGrant}
                        onClick={() => onChange(removeAccessSubject(access, entry.kind, entry.id))}
                        className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-danger/10 hover:text-danger"
                      >
                        <X className="size-3.5" strokeWidth={1.75} />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <ShieldCheck className="size-3.5 shrink-0" strokeWidth={1.75} />
        <span>{t.adminAlwaysHint}</span>
      </p>
    </div>
  );
}
