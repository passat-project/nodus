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
    const channels = await this.repository.projectChannelsByFileId(fileId, userId);
    if (channels.length === 0) return null;

    // Если хотя бы один проектный канал с этим fileId закрыт или пользователь в нём
    // не состоит — ставим вето `immutable: true`, запрещая редактирование общего файла
    // даже через пересланную копию в другом чате (#1711).
    if (channels.some((ch) => ch.entityClosed || !ch.isMember)) {
      return { canView: false, canEdit: false, immutable: true };
    }

    const permissions = await this.roles.effectivePermissions(userId, undefined, { fresh: true });
    const actor = { id: userId, permissions };
    for (const ch of channels) {
      // Синхронно проверяем актуальную видимость проекта (закрывает окно outbox для `project.channel.post`, #2038).
      if (
        !(await this.projectChat.canView(ch.projectId, actor)) ||
        !(await this.projectChat.canPost(ch.projectId, actor))
      ) {
        return { canView: false, canEdit: false, immutable: true };
      }
    }
    return { canView: true, canEdit: true };
  }
}
