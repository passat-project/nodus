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
import {
  PROJECT_CHAT_READER,
  type ProjectChatReader,
} from '../../projects/ports/project-reader.port.js';
import { ChatFileAccessRepository } from '../file-access/chat-file-access.repository.js';

/**
 * Контрибьютор права редактирования офисных вложений в проектных каналах (#1711):
 * - живёт в `ChatModule`, где доступны `PROJECT_CHAT_READER` и `ROLE_MEMBERSHIP_READER`;
 * - для участников незакрытого `project_channel` с правом публикации (`projectChat.canPost`,
 *   включая руководителя, помощников проекта и держателей `project.channel.post`) выдаёт
 *   `{ canView: true, canEdit: true }`;
 * - для рядовых участников без права публикации возвращает `null` (оставляя read-only
 *   решение `ChatFileAccess`).
 */
@Injectable()
export class ProjectChannelFileAccess implements FileAccessContributor {
  /** Маркер контекста для `FileAccessRegistry` (DiscoveryService). */
  static readonly fileAccessContext = 'chat_project_channel';
  readonly fileAccessContext = ProjectChannelFileAccess.fileAccessContext;

  constructor(
    private readonly repository: ChatFileAccessRepository,
    @Inject(PROJECT_CHAT_READER) private readonly projectChat: ProjectChatReader,
    @Inject(ROLE_MEMBERSHIP_READER) private readonly roles: RoleMembershipReader,
    @Optional() private readonly featureFlags?: FeatureFlagService,
  ) {}

  async check(fileId: string, userId: string): Promise<FileAccessDecision | null> {
    if (this.featureFlags && !(await this.featureFlags.isEnabled('chat'))) {
      return null;
    }
    const projectIds = await this.repository.projectChannelIdsForMemberFile(fileId, userId);
    if (projectIds.length === 0) return null;

    const permissions = await this.roles.effectivePermissions(userId, undefined, { fresh: true });
    for (const projectId of projectIds) {
      if (await this.projectChat.canPost(projectId, { id: userId, permissions })) {
        return { canView: true, canEdit: true };
      }
    }
    return null;
  }
}
