import { ErrorCode, Permission, type AuthUser } from '@nodus/contracts';

import { AiPrivacyContext } from '../../../core/privacy/ai-privacy-context.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import { ALL_PROJECT_ROLES } from './task-project-move.guard.js';

/**
 * Выравнивает проверку доступа к проекту/папке в `POST /tasks/:id/move-preview`
 * с `PATCH /tasks/:id` ДО чтения узла (#1918): внешний участник задачи закрытого
 * проекта получает одинаковый `403` для `{ nodeId: null }`, реального и случайного UUID.
 */
export async function assertMovePreviewProjectAccess(
  projects: ProjectReader | undefined,
  user: AuthUser,
  projectId: string | null,
  nodeId: string | null,
): Promise<void> {
  if (!projectId || !projects) return;
  const visibility = await projects.visibilityOf(projectId);
  if (visibility === 'secret') {
    if (AiPrivacyContext.shouldExcludeConfidential()) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Project is not available', {
        projectId,
      });
    }
    if (!user.permissions.includes(Permission.PROJECT_VIEW_SECRET)) {
      const members = await projects.usersWithRoles(projectId, ALL_PROJECT_ROLES);
      if (!members.includes(user.id)) {
        throw DomainException.forbidden('Only project members can change task folder');
      }
    }
  }
  if (nodeId !== null) {
    await projects.assertTaskProjectVisible(user, projectId);
  }
}
