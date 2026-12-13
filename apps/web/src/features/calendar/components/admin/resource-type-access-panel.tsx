import { Building2, Globe, Shield, ShieldCheck, X } from 'lucide-react';
import { useMemo } from 'react';
import { ui, type ResourceTypeAccess } from '@nodus/contracts';

import { useDepartmentsList } from '../../../../shared/api/departments-list.js';
import { useRoles } from '../../../../shared/api/roles.js';
import { useActiveUsersList } from '../../../../shared/api/users-list.js';
import { withoutPatronymic } from '../../../../shared/lib/format.js';
import { PersonAvatar } from '../../../../shared/ui/person-avatar.js';
import {
  applyResourceEveryoneFlags,
  applyResourceSubjectFlags,
  defaultResourcePresetForSubject,
  describeResourceEveryoneHint,
  extractResourceAccessSubjects,
  getResourceEveryoneFlags,
  isResourceEveryoneFull,
  presetToResourceFlags,
  removeResourceAccessSubject,
  type ResourceAccessSubjectEntry,
  type ResourceSubjectKind,
} from './resource-type-access-model.js';
import { ResourceAccessAddPopover } from './resource-access-add-popover.js';
import { ResourceAccessLevelPopover } from './resource-access-level-popover.js';

/**
 * Редактор прав доступа типа ресурса (#470) — 1-в-1 повторяет паттерн
 * `RegistryAccessEditor` («Общий доступ + список особых прав»):
 * 1. Сверху — базовый уровень для всех сотрудников компании.
 * 2. Ниже — только роли, подразделения и сотрудники с особыми правами
 *    + единая кнопка «+ Добавить» с поиском по 3 вкладкам.
 */
export function ResourceTypeAccessPanel({
  access,
  readOnly,
  onChange,
}: {
  access: ResourceTypeAccess;
  readOnly: boolean;
  onChange: (next: ResourceTypeAccess) => void;
}) {
  const { data: rolesData } = useRoles();
  const roles = useMemo(() => rolesData ?? [], [rolesData]);
  const departments = useDepartmentsList();
  const { data: usersPage } = useActiveUsersList();
  const users = useMemo(() => usersPage?.items ?? [], [usersPage?.items]);
  const t = ui.calendar.admin.access;

  const everyoneFlags = useMemo(() => getResourceEveryoneFlags(access), [access]);
  const everyoneFull = isResourceEveryoneFull(everyoneFlags);
  const subjects = useMemo(() => extractResourceAccessSubjects(access), [access]);
  const existingKeys = useMemo(
    () => new Set(subjects.map((entry) => `${entry.kind}:${entry.id}`)),
    [subjects],
  );

  const roleById = useMemo(() => new Map(roles.map((r) => [r.id, r])), [roles]);
  const departmentById = useMemo(() => new Map(departments.map((d) => [d.id, d])), [departments]);
  const userById = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);

  const handleAddSubject = (kind: ResourceSubjectKind, id: string) => {
    const preset = defaultResourcePresetForSubject(everyoneFlags);
    onChange(applyResourceSubjectFlags(access, kind, id, presetToResourceFlags(preset)));
  };

  /** Резолвит отображаемые название, подпись и аватар строки особых прав. */
  const resolveSubjectMeta = (entry: ResourceAccessSubjectEntry) => {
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
                {describeResourceEveryoneHint(everyoneFlags)}
              </p>
            </div>
          </div>

          <ResourceAccessLevelPopover
            flags={everyoneFlags}
            isEveryone
            disabled={readOnly}
            ariaLabel={t.everyoneTitle}
            onSelectPreset={(preset) =>
              onChange(applyResourceEveryoneFlags(access, presetToResourceFlags(preset)))
            }
            onToggleAction={(action, enabled) =>
              onChange(applyResourceEveryoneFlags(access, { ...everyoneFlags, [action]: enabled }))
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
          {!readOnly && !everyoneFull ? (
            <ResourceAccessAddPopover
              roles={roles}
              departments={departments}
              users={users}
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
                        <p className="truncate text-sm font-medium text-foreground">{meta.title}</p>
                        <p className="truncate text-xs text-muted-foreground">{meta.subtitle}</p>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <ResourceAccessLevelPopover
                        flags={entry.effectiveFlags}
                        inheritedFlags={everyoneFlags}
                        disabled={readOnly}
                        ariaLabel={meta.title}
                        onSelectPreset={(preset) =>
                          onChange(
                            applyResourceSubjectFlags(
                              access,
                              entry.kind,
                              entry.id,
                              presetToResourceFlags(preset),
                            ),
                          )
                        }
                        onToggleAction={(action, enabled) =>
                          onChange(
                            applyResourceSubjectFlags(access, entry.kind, entry.id, {
                              ...entry.effectiveFlags,
                              [action]: enabled,
                            }),
                          )
                        }
                        onRemove={
                          readOnly
                            ? undefined
                            : () =>
                                onChange(removeResourceAccessSubject(access, entry.kind, entry.id))
                        }
                      />
                      {!readOnly ? (
                        <button
                          type="button"
                          aria-label={`${t.removeGrant}: ${meta.title}`}
                          title={t.removeGrant}
                          onClick={() =>
                            onChange(removeResourceAccessSubject(access, entry.kind, entry.id))
                          }
                          className="flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-danger/10 hover:text-danger"
                        >
                          <X className="size-4" strokeWidth={1.75} />
                        </button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <ShieldCheck className="size-4 shrink-0" strokeWidth={1.75} />
        <span>{t.allAlwaysHint}</span>
      </p>
    </div>
  );
}
