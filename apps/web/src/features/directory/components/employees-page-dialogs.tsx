import type { DepartmentNode, UserListItem } from '@nodus/contracts';

import type { DepartmentOption } from '../../../shared/api/departments-list.js';
import { DepartmentActionDialogs } from './department-action-dialogs.js';
import { DepartmentDialog } from './department-dialog.js';
import { EmployeeSettingsDialog } from './employee-settings-dialog.js';
import { InviteDialog } from './invite-dialog.js';

/** Состояние модального диалога создания/редактирования подразделения. */
export interface DepartmentDialogState {
  open: boolean;
  parentId: string | null;
  editing: DepartmentNode | null;
}

/**
 * Модальные окна страницы сотрудников (#768, #1151): настройки, приглашение,
 * перевод/удаление подразделения и форма создания/правки отдела.
 */
export function EmployeesPageDialogs({
  isStructureTab,
  settingsOpen,
  onCloseSettings,
  canManage,
  users,
  roots,
  departmentOptions,
  inviteOpen,
  onInviteOpenChange,
  inviteDepartmentId,
  transferNode,
  deleteNode,
  onTransferOpenChange,
  onDeleteOpenChange,
  onMoved,
  onDeleted,
  deptDialog,
  onDeptDialogOpenChange,
}: {
  isStructureTab: boolean;
  settingsOpen: boolean;
  onCloseSettings: () => void;
  canManage: boolean;
  users: UserListItem[];
  roots: DepartmentNode[];
  departmentOptions: DepartmentOption[];
  inviteOpen: boolean;
  onInviteOpenChange: (open: boolean) => void;
  inviteDepartmentId: string | null;
  transferNode: DepartmentNode | null;
  deleteNode: DepartmentNode | null;
  onTransferOpenChange: (open: boolean) => void;
  onDeleteOpenChange: (open: boolean) => void;
  onMoved: (node: DepartmentNode, userId: string) => void;
  onDeleted: (parentId: string) => void;
  deptDialog: DepartmentDialogState;
  onDeptDialogOpenChange: (open: boolean) => void;
}) {
  return (
    <>
      {settingsOpen && isStructureTab ? (
        <EmployeeSettingsDialog users={users} canManage={canManage} onClose={onCloseSettings} />
      ) : null}
      <InviteDialog
        open={inviteOpen}
        onOpenChange={onInviteOpenChange}
        initialDepartmentId={inviteDepartmentId}
      />
      <DepartmentActionDialogs
        transferNode={transferNode}
        deleteNode={deleteNode}
        roots={roots}
        users={users}
        departmentOptions={departmentOptions}
        onTransferOpenChange={onTransferOpenChange}
        onDeleteOpenChange={onDeleteOpenChange}
        onMoved={onMoved}
        onDeleted={onDeleted}
      />
      <DepartmentDialog
        open={deptDialog.open}
        onOpenChange={onDeptDialogOpenChange}
        kind="management"
        parentId={deptDialog.parentId}
        editing={deptDialog.editing}
        users={users}
        departmentOptions={departmentOptions}
      />
    </>
  );
}
