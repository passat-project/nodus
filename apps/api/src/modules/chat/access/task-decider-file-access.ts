import { Inject, Injectable, Optional } from '@nestjs/common';

import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import type {
  FileAccessContributor,
  FileAccessDecision,
} from '../../../core/ports/file-access.port.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../../core/ports/role-membership.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { TaskDeciderFileAccessRepository } from '../file-access/task-decider-file-access.repository.js';

/**
 * Вложения чата задачи для не-участников с тихим доступом (#433, #1961):
 * файл, приложенный к беседе задачи, виден без права правки (`canEdit: false`)
 * держателю текущего шага (`isDecider`) и любому зрителю, видящему
 * неконфиденциальную задачу через `canView` (админ, руководитель/коллега отдела,
 * зритель открытого проекта). Отдельный контрибьютор с маркером `chat`.
 */
@Injectable()
export class TaskDeciderFileAccess implements FileAccessContributor {
  static readonly fileAccessContext = 'chat';
  readonly fileAccessContext = TaskDeciderFileAccess.fileAccessContext;

  constructor(
    private readonly repository: TaskDeciderFileAccessRepository,
    @Inject(TASK_CHAT_READER) private readonly tasks: TaskChatReader,
    @Optional() private readonly featureFlags?: FeatureFlagService,
    @Optional() @Inject(ROLE_MEMBERSHIP_READER) private readonly roles?: RoleMembershipReader,
  ) {}

  async check(fileId: string, userId: string): Promise<FileAccessDecision | null> {
    // SEC-14 (I10): при отключённом модуле чата или задач доступ не выдаётся.
    if (
      this.featureFlags &&
      (!(await this.featureFlags.isEnabled('chat')) ||
        !(await this.featureFlags.isEnabled('tasks')))
    ) {
      return null;
    }
    const taskIds = await this.repository.taskIdsByFileId(fileId);
    if (taskIds.length === 0) return null;

    let cachedPermissions: readonly string[] | undefined;
    const confidentialSet =
      typeof this.tasks.confidentialTaskIds === 'function'
        ? await this.tasks.confidentialTaskIds(taskIds)
        : new Set<string>();

    for (const taskId of taskIds) {
      if (await this.tasks.isDecider(taskId, userId)) {
        return { canView: true, canEdit: false };
      }
      if (!confidentialSet.has(taskId) && typeof this.tasks.canView === 'function') {
        if (cachedPermissions === undefined) {
          cachedPermissions =
            typeof this.roles?.effectivePermissions === 'function'
              ? await this.roles.effectivePermissions(userId, undefined, { fresh: true })
              : [];
        }
        if (await this.tasks.canView(taskId, { id: userId, permissions: cachedPermissions })) {
          return { canView: true, canEdit: false };
        }
      }
    }
    return null;
  }
}
