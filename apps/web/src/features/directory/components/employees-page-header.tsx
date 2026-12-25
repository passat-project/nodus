import { UserPlus } from 'lucide-react';
import type { DepartmentNode, UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import type { DataTableField } from '../../../shared/views/data-table.js';
import { EMPLOYEE_BUILTIN_PRESETS } from '../../../shared/views/employee-filter-fields.js';
import type { FilterFieldDef } from '../../../shared/views/list-filters.js';
import { ListToolbar } from '../../../shared/views/list-toolbar.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import type { FilterWorkspaceState } from '../../../shared/views/use-filter-workspace.js';
import { ViewSettings } from '../../../shared/views/view-settings.js';
import { StructureHeader } from './structure-header.js';

/**
 * Шапки двух вкладок «Сотрудников» (#768/#101): «Структура» — общая шапка с
 * поиском и должностями; «Список» — заголовок, инструменты и primary
 * «Пригласить». Вынесено из страницы (I5): страница держит композицию
 * канваса, панелей и диалогов.
 */
export function EmployeesPageHeader({
  structure,
  staffCount,
  rowWidth,
  canManage,
  panelVisible,
  roots,
  users,
  toolbar,
  filterDefs,
  defs,
  onInvite,
  onOpenSettings,
  onPickDepartment,
  onPickEmployee,
}: {
  structure: boolean;
  staffCount: number;
  rowWidth: number;
  canManage: boolean;
  /** Панель отдела открыта и держит шестерёнку настроек. */
  panelVisible: boolean;
  roots: DepartmentNode[];
  users: readonly UserListItem[];
  toolbar: FilterWorkspaceState;
  filterDefs: FilterFieldDef<UserListItem>[];
  defs: DataTableField<UserListItem>[];
  onInvite: () => void;
  onOpenSettings: () => void;
  onPickDepartment: (id: string) => void;
  onPickEmployee: (user: UserListItem) => void;
}) {
  const isMobile = useIsMobile();

  if (structure) {
    return (
      <StructureHeader
        staffCount={staffCount}
        rowWidth={rowWidth}
        canManage={canManage}
        panelVisible={panelVisible}
        roots={roots}
        users={users}
        onInvite={onInvite}
        onOpenSettings={onOpenSettings}
        onPickDepartment={onPickDepartment}
        onPickEmployee={onPickEmployee}
      />
    );
  }

  if (isMobile) {
    return (
      <div className="shrink-0">
        <ListToolbar
          className="min-w-0 flex-1"
          toolbar={toolbar}
          workspace={toolbar}
          defs={filterDefs}
          builtinPresets={EMPLOYEE_BUILTIN_PRESETS}
          mobileJournal
          mobileCount={staffCount}
        />
      </div>
    );
  }

  return (
    <div className="flex h-14 shrink-0 items-center gap-3 pr-0 pl-6">
      <h1 className="shrink-0 text-xl font-semibold text-balance text-foreground">
        {ui.employees.title}
        <span className="ml-2 align-middle font-mono text-label-lg font-normal text-muted-foreground tabular-nums">
          {staffCount}
        </span>
      </h1>
      <ListToolbar
        className="min-w-0 flex-1 px-0"
        toolbar={toolbar}
        workspace={toolbar}
        defs={filterDefs}
        builtinPresets={EMPLOYEE_BUILTIN_PRESETS}
        left={
          canManage ? (
            <Button onClick={onInvite}>
              <UserPlus data-icon="inline-start" />
              {ui.employees.invite}
            </Button>
          ) : undefined
        }
        right={<ViewSettings viewKey="directory.employees" defs={defs} />}
      />
    </div>
  );
}
