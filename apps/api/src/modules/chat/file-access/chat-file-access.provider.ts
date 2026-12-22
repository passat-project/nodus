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
  type ChatFileConversationRow,
} from './chat-file-access.repository.js';

/** Проверяет, что строковое значение из БД является валидной ролью участника беседы. */
function isMemberRole(role: string | null): role is ConversationMemberRole {
  return role === 'owner' || role === 'admin' || role === 'member';
}

/** Проектный канал оценивается отдельным контрибьютором `ProjectChannelFileAccess` в `ChatModule`. */
function isProjectBoundChannel(row: ChatFileConversationRow): boolean {
  return row.type === 'project_channel' && row.projectId !== null;
}

/** Проверяет, даёт ли не-проектный-канал участнику право на редактирование офисных вложений (#1711). */
function canEditInNonProjectChannel(row: ChatFileConversationRow): boolean {
  if (row.entityClosed) return false;
  if (!isMemberRole(row.role)) return false;
  return can(row.role, parsePermissions(row.permissions), 'post');
}

/**
 * Контрибьютор прав chat для движка просмотра файлов (#138, #1711): файл виден
 * участникам бесед, где он приложен к сообщению. Если хотя бы одна живая беседа
 * с этим `fileId` закрыта или запрещает пользователю публикацию (в т.ч. после
 * пересылки в другую беседу), выставляется вето `immutable: true` — документ
 * доступен только для чтения.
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
    // Сначала проверяем наличие живых бесед с этим файлом.
    const liveConversations = await this.repository.liveConversationsByFileId(fileId, userId);
    if (liveConversations.length === 0) {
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

    const memberConversations = liveConversations.filter((row) => row.role !== null);
    if (memberConversations.length === 0) {
      return { canView: false, canEdit: false, deny: true };
    }

    // Если среди ВСЕХ живых бесед с этим fileId есть закрытая или не-проектная-канальная
    // беседа, где у пользователя нет права записи (вкл. пересылку из read-only канала),
    // ставим жёсткое вето `immutable: true`, запрещающее перезапись общего файла in-place.
    const hasReadOnlyOrClosed = liveConversations.some(
      (row) =>
        row.entityClosed || (!isProjectBoundChannel(row) && !canEditInNonProjectChannel(row)),
    );
    if (hasReadOnlyOrClosed) {
      return { canView: true, canEdit: false, deny: true, immutable: true };
    }

    const canEditNonProject = memberConversations.some(
      (row) => !isProjectBoundChannel(row) && canEditInNonProjectChannel(row),
    );
    if (canEditNonProject) {
      return { canView: true, canEdit: true };
    }

    // Файл присутствует только в открытых проектных каналах: просмотр разрешён,
    // право редактирования (либо `immutable: true`) выносит `ProjectChannelFileAccess`.
    return { canView: true, canEdit: false, deny: true };
  }
}
