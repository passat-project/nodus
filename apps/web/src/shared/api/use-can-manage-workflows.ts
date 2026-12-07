import { Permission, type ProcessCategory } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';

/** Право настройки маршрутов (#378, #856): по умолчанию у администратора,
 *  ролям выдаётся во вкладке «Права доступа» «Автоматизации» (#379, ADR-0034).
 *  Для категории `'project'` достаточно `project_setup.manage` или `workflow.manage`.
 *  Сервер — истина (I8); хук прячет инструменты настройки в UI. */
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
