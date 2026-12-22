import { Injectable, Optional } from '@nestjs/common';
import type { ConversationMemberRole } from '@nodus/contracts';

import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import type {
  FileAccessContributor,
  FileAccessDecision,
} from '../../../core/ports/file-access.port.js';
import { can, parsePermissions } from '../permissions.js';
import {
  ChatFileAccessRepository,
  type ChatFileMemberConversationRow,
} from './chat-file-access.repository.js';

/**
 * Проверяет, даёт ли данная беседа участнику право на редактирование офисных
 * вложений без привлечения внешних модулей (#1711):
 * - закрытые сущности (`entityClosed === true`) — только чтение;
 * - проектный канал (`project_channel` с `projectId !== null`) оценивается
 *   отдельным контрибьютором `ProjectChannelFileAccess` в `ChatModule`
 *   (через `PROJECT_CHAT_READER.canPost`), поэтому здесь всегда `false`;
 * - для ручных каналов (`company_news`, каналы без проекта) и остальных бесед
 *   проверяется матрица `can(role, permissions, 'post')`.
 */
/** Проверяет, что строковое значение из БД является валидной ролью участника беседы. */
function isMemberRole(role: string): role is ConversationMemberRole {
  return role === 'owner' || role === 'admin' || role === 'member';
}

function canEditInChatConversation(row: ChatFileMemberConversationRow): boolean {
  if (row.entityClosed) return false;
  if (row.type === 'project_channel' && row.projectId !== null) return false;
  if (!isMemberRole(row.role)) return false;
  return can(row.role, parsePermissions(row.permissions), 'post');
}

/**
 * Контрибьютор прав chat для движка просмотра файлов (#138, #1711): файл виден
 * участникам бесед, где он приложен к сообщению. Право правки выдаётся только
 * при наличии права публикации (`permissions.post` / `ProjectChannelFileAccess`)
 * и незакрытой сущности (`!entityClosed`).
 *
 * Самодостаточен внутри `@Global()` `ChatFileAccessModule`; права правки в
 * проектных каналах (`ProjectChannelFileAccess`) и приватность текста проектных
 * бесед (`ProjectChatConfidentialFileAccess`) живут в `ChatModule`.
 */
@Injectable()
export class ChatFileAccess implements FileAccessContributor {
  /** Маркер контекста для реестра прав файлов (#55). */
  static readonly fileAccessContext = 'chat';
  readonly fileAccessContext = ChatFileAccess.fileAccessContext;

  constructor(
    private readonly repository: ChatFileAccessRepository,
    @Optional() private readonly featureFlags?: FeatureFlagService,
  ) {}

  async check(fileId: string, userId: string): Promise<FileAccessDecision | null> {
    const conversationIds = await this.repository.conversationIdsByFileId(fileId);
    if (conversationIds.length === 0) {
      // SEC-19: если файл уже был привязан к сообщению (пусть и удалённому),
      // контекст чата закрывает возврат доступа по ownerId.
      if (await this.repository.hasAnyClaimedAttachment?.(fileId)) {
        return { canView: false, canEdit: false, deny: true };
      }
      return null;
    }
    // SEC-14 (I10): при отключённом модуле чата доступ к вложениям чата закрывается (fail-closed).
    if (this.featureFlags && !(await this.featureFlags.isEnabled('chat'))) {
      return { canView: false, canEdit: false, deny: true };
    }

    const memberConversations = await this.repository.memberConversationsByFileId(fileId, userId);
    if (memberConversations.length === 0) {
      return { canView: false, canEdit: false, deny: true };
    }
    const canEdit = memberConversations.some((row) => canEditInChatConversation(row));
    if (canEdit) {
      return { canView: true, canEdit: true };
    }
    // Просмотр разрешён, но редактирование через owner-fallback закрыто (`deny: true`):
    // если у пользователя есть право публикации в проектном канале или другой контекст
    // даёт `canEdit: true`, `evaluateFileAccess` объединит их через `contextCanEdit`.
    return { canView: true, canEdit: false, deny: true };
  }
}
