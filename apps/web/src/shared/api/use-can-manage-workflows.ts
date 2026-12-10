import { Permission, type ProcessCategory } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';

/** Право настройки маршрутов (#378, #856): по умолчанию у администратора,
 *  ролям выдаётся во вкладке «Права доступа» «Автоматизации» (#379, ADR-0034).
 *  Для категории `'project'` соответствует серверному `assertCanEditWorkflow('project')`
 *  — требуется `project_setup.manage`. Сервер — истина (I8). */
export function useCanManageWorkflows(category?: ProcessCategory): boolean {
  const permissions = useAuthStore((s) => s.user?.permissions);
  if (!permissions) return false;
  if (category === 'project') {
    return permissions.includes(Permission.PROJECT_SETUP_MANAGE);
  }
  return permissions.includes(Permission.WORKFLOW_MANAGE);
}
