import { useMemo, useState } from 'react';
import { Pencil, Plus, Shield, Trash2, UserCheck, Users } from 'lucide-react';
import type { ProjectType, ProjectTypeRole } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Badge } from '@nodus/ui/components/badge';
import { Button } from '@nodus/ui/components/button';
import { NodeLabel } from '@nodus/ui/components/node-label';

import { useDepartmentsList } from '../../../../shared/api/departments-list.js';
import { useActiveUsersList } from '../../../../shared/api/users-list.js';
import { EntityCardList } from '../../../../shared/ui/entity-card-list.js';
import { useProjectTypeRoles } from '../../api/project-type-roles.js';
import { ProjectTypeRoleDeleteDialog } from './project-type-role-delete-dialog.js';
import { ProjectTypeRoleDialog } from './project-type-role-dialog.js';

/**
 * Вкладка «Роли» типа проекта (#38 п.13):
 * - сверху блок встроенных ролей проекта (только чтение);
 * - ниже список именованных ролей типа проекта (`EntityCardList`) с источниками
 *   по умолчанию (руководитель подразделения / сотрудник / присутствующий в подразделении)
 *   и защитой удаления (`/usage`).
 */
export function ProjectTypeRolesTab({ type, canSetup }: { type: ProjectType; canSetup: boolean }) {
  const s = ui.projectScheme.roles;
  const rolesQuery = useProjectTypeRoles(type.id);
  const departments = useDepartmentsList();
  const usersQuery = useActiveUsersList();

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

  const roles = rolesQuery.data ?? type.roles ?? [];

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

  const builtinRoles = [
    { id: 'manager', label: s.builtinManager },
    { id: 'assistant', label: s.builtinAssistant },
    { id: 'participant', label: s.builtinParticipant },
    { id: 'observer', label: s.builtinObserver },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="flex flex-wrap items-center justify-between gap-3 px-6 pt-5 pb-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <NodeLabel label={s.customGroup} />
          {roles.length > 0 ? <p className="text-xs text-muted-foreground">{s.emptyHint}</p> : null}
        </div>
        {canSetup ? (
          <Button type="button" size="sm" onClick={() => setEditing('new')}>
            <Plus className="size-4" strokeWidth={1.75} />
            {s.addRole}
          </Button>
        ) : null}
      </div>

      <EntityCardList
        items={roles}
        itemKey={(role) => role.id}
        label={s.customGroup}
        emptyTitle={s.emptyTitle}
        emptyDescription={s.emptyHint}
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
