import { Injectable, Optional } from '@nestjs/common';

import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import type {
  FileAccessContributor,
  FileAccessDecision,
} from '../../../core/ports/file-access.port.js';
import { ChatFileAccessRepository } from './chat-file-access.repository.js';

/**
 * Контрибьютор прав chat для движка просмотра файлов (#138): файл виден
 * участникам бесед, где он приложен к сообщению. Право правки = право
 * контекста: участник беседы может править вложение (ко-эдитинг модели
 * Битрикс24; вложение принадлежит беседе, а не автору сообщения).
 *
 * Самодостаточен внутри `@Global()` `ChatFileAccessModule`; приватность текста
 * проектных бесед (ADR-0050) проверяет `ProjectChatConfidentialFileAccess` в `ChatModule`.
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
    for (const conversationId of conversationIds) {
      const role = await this.repository.membershipRole(conversationId, userId);
      if (role) return { canView: true, canEdit: true };
    }
    return { canView: false, canEdit: false, deny: true };
  }
}
