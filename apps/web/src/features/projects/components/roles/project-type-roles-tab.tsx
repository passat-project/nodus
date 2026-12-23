import { useMemo, useState } from 'react';
import { Pencil, Plus, Shield, Trash2, UserCheck, Users } from 'lucide-react';
import type { ProjectType, ProjectTypeRole } from '@nodus/contracts';
import { filterWithLayoutFallback, ui } from '@nodus/contracts';
import { Badge } from '@nodus/ui/components/badge';
import { Button } from '@nodus/ui/components/button';
import { NodeLabel } from '@nodus/ui/components/node-label';

import { useDepartmentsList } from '../../../../shared/api/departments-list.js';
import { useActiveUsersList } from '../../../../shared/api/users-list.js';
import { EntityCardList } from '../../../../shared/ui/entity-card-list.js';
import { CardTabToolbar } from '../../../../shared/ui/entity-card/card-tab-toolbar.js';
import type { FilterFieldDef } from '../../../../shared/views/list-filters.js';
import { ListToolbar, ListToolbarSummary } from '../../../../shared/views/list-toolbar.js';
import { useListToolbar } from '../../../../shared/views/use-list-toolbar.js';
import { useProjectTypeRoles } from '../../api/project-type-roles.js';
import { ProjectTypeRoleDeleteDialog } from './project-type-role-delete-dialog.js';
import { ProjectTypeRoleDialog } from './project-type-role-dialog.js';

const VIEW_KEY = 'processes.type-roles';

/**
 * Вкладка «Роли» типа проекта (#38 п.13):
 * оформлена в едином стандарте вкладок «Правила» и «Типы задач» —
 * `CardTabToolbar` + `ListToolbar` (primary-кнопка слева + поиск) и `EntityCardList`
 * без лишних пояснительных простыней в теле.
 */
export function ProjectTypeRolesTab({ type, canSetup }: { type: ProjectType; canSetup: boolean }) {
  const s = ui.projectScheme.roles;
  const rolesQuery = useProjectTypeRoles(type.id);
  const departments = useDepartmentsList();
  const usersQuery = useActiveUsersList();
  const toolbar = useListToolbar(VIEW_KEY);

  const [editing, setEditing] = useState<ProjectTypeRole | 'new' | null>(null);
  const [deleting, setDeleting] = useState<ProjectTypeRole | null>(null);

  const deptById = useMemo(
    () => new Map(departments.map((d) => [d.id, d.name] as const)),
    [departments],
  );
  const userById = useMemo(
    () => new Map((usersQuery.data?.items ?? []).map((u) => [u.id, u.displayName] as const)),
    [usersQuery.data],
  );

  const roles = useMemo(() => rolesQuery.data ?? type.roles ?? [], [rolesQuery.data, type.roles]);

  /** Формирует человекочитаемую сводку источника по умолчанию для роли. */
  function describeSource(role: ProjectTypeRole): string {
    const kindLabel = s.sources[role.source.kind];
    if (role.source.kind === 'department_head' || role.source.kind === 'present_in_department') {
      const deptName = deptById.get(role.source.departmentId);
      return deptName ? `${kindLabel} · ${deptName}` : kindLabel;
    }
    if (role.source.kind === 'user') {
      const userName = userById.get(role.source.userId);
      return userName ? `${kindLabel} · ${userName}` : kindLabel;
    }
    return kindLabel;
  }

  const q = toolbar.query.trim();
  // Поиск проектных ролей по названию и источнику с fallback по раскладке клавиатуры.
  const filtered = useMemo(
    () =>
      filterWithLayoutFallback(
        roles,
        toolbar.query,
        (role, needle) =>
          role.name.toLowerCase().includes(needle) ||
          describeSource(role).toLowerCase().includes(needle),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deptById/userById меняются вместе с данными запросов
    [roles, toolbar.query, deptById, userById],
  );

  const builtinRoles = [
    { id: 'manager', label: s.builtinManager },
    { id: 'assistant', label: s.builtinAssistant },
    { id: 'participant', label: s.builtinParticipant },
    { id: 'observer', label: s.builtinObserver },
  ];

  return (
    <div className="@container relative flex h-full min-h-0 flex-col">
      <CardTabToolbar>
        <ListToolbar
          className="min-w-0 flex-1 px-0"
          toolbar={toolbar}
          defs={[] as FilterFieldDef<ProjectTypeRole>[]}
          left={
            canSetup ? (
              <Button type="button" onClick={() => setEditing('new')}>
                <Plus data-icon="inline-start" />
                {s.addRole}
              </Button>
            ) : undefined
          }
          right={
            <ListToolbarSummary>
              {ui.automation.entry.connectedSummary.replace('{count}', String(roles.length))}
            </ListToolbarSummary>
          }
        />
      </CardTabToolbar>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <EntityCardList
          items={filtered}
          itemKey={(role) => role.id}
          label={s.customGroup}
          emptyTitle={q ? ui.automation.entry.searchEmpty : s.emptyTitle}
          className="flex-none pb-4"
          icon={() => (
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <UserCheck className="size-4" strokeWidth={1.75} aria-hidden />
            </span>
          )}
          title={(role) => role.name}
          badges={(role) =>
            role.showInForm ? (
              <Badge variant="secondary" className="h-5 leading-none font-normal">
                <span className="optical-center">{s.shownInFormBadge}</span>
              </Badge>
            ) : null
          }
          subtitle={describeSource}
          onOpen={canSetup ? (role) => setEditing(role) : undefined}
          rowMenu={
            canSetup
              ? (role) => [
                  {
                    id: 'edit',
                    label: s.editRole,
                    icon: <Pencil className="size-4" strokeWidth={1.75} />,
                    onSelect: () => setEditing(role),
                  },
                  {
                    id: 'delete',
                    label: s.deleteRole,
                    icon: <Trash2 className="size-4" strokeWidth={1.75} />,
                    destructive: true,
                    onSelect: () => setDeleting(role),
                  },
                ]
              : undefined
          }
        />

        <div className="flex flex-col gap-2 px-6 pt-2 pb-6">
          <NodeLabel label={s.builtinGroup} />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {builtinRoles.map((item) => (
              <div
                key={item.id}
                className="flex items-center gap-2.5 rounded-xl border border-border/70 bg-muted/20 px-3.5 py-2.5"
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                  {item.id === 'manager' ? (
                    <Shield className="size-4" strokeWidth={1.75} aria-hidden />
                  ) : (
                    <Users className="size-4" strokeWidth={1.75} aria-hidden />
                  )}
                </span>
                <span className="text-sm font-medium text-foreground">{item.label}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {editing ? (
        <ProjectTypeRoleDialog
          typeId={type.id}
          role={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}

      {deleting ? (
        <ProjectTypeRoleDeleteDialog
          typeId={type.id}
          role={deleting}
          onClose={() => setDeleting(null)}
        />
      ) : null}
    </div>
  );
}
