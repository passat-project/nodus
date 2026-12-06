import { Permission, type ProcessCategory } from '@nodus/contracts';

import { useAuthStore } from '../../../shared/auth-store.js';

/** Право настройки маршрутов (#378, #856): по умолчанию у администратора;
 *  для маршрута типа проекта (`category === 'project'`) достаточно
 *  `project_setup.manage` или `workflow.manage`. Сервер — истина (I8). */
export function useCanManageWorkflows(category?: ProcessCategory): boolean {
  const permissions = useAuthStore((s) => s.user?.permissions);
  if (!permissions) return false;
  if (category === 'project') {
    return (
      permissions.includes(Permission.PROJECT_SETUP_MANAGE) ||
      permissions.includes(Permission.WORKFLOW_MANAGE)
    );
  }
  return permissions.includes(Permission.WORKFLOW_MANAGE);
}
