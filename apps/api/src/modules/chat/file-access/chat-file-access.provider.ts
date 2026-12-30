import { Inject, Injectable, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { ConversationMemberRole } from '@nodus/contracts';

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
import { TASK_CHAT_READER, type TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { can, parsePermissions } from '../permissions.js';
import {
  ChatFileAccessRepository,
  type ChatFileConversationRow,
} from './chat-file-access.repository.js';

/** Проверяет, что строковое значение из БД является валидной ролью участника беседы. */
function isMemberRole(role: string | null): role is ConversationMemberRole {
  return role === 'owner' || role === 'admin' || role === 'member';
}

/** Проектные беседы, чья видимость напрямую зависит от участия в проекте (#2038). */
function isProjectConversationType(type: string): boolean {
  return type === 'project_chat' || type === 'project_channel' || type === 'project_node';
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
    @Optional() @Inject(TASK_CHAT_READER) private readonly taskChat?: TaskChatReader,
    @Optional() @Inject(ROLE_MEMBERSHIP_READER) private readonly roles?: RoleMembershipReader,
    @Optional() private readonly moduleRef?: ModuleRef,
    @Optional() @Inject(PROJECT_CHAT_READER) private readonly projectChat?: ProjectChatReader,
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

    // Синхронная проверка доступа к задачам (`type === 'task'`, #1714) и проектным беседам (#2038).
    const [deniedTaskIds, deniedProjectIds] = await Promise.all([
      this.findDeniedTaskIds(memberConversations, userId),
      this.findDeniedProjectIds(memberConversations, userId),
    ]);
    const isDeniedRow = (row: ChatFileConversationRow): boolean =>
      (row.type === 'task' && Boolean(row.taskId) && deniedTaskIds.has(row.taskId!)) ||
      (isProjectConversationType(row.type) &&
        Boolean(row.projectId) &&
        deniedProjectIds.has(row.projectId!));
    const accessibleMemberConversations =
      deniedTaskIds.size === 0 && deniedProjectIds.size === 0
        ? memberConversations
        : memberConversations.filter((row) => !isDeniedRow(row));
    if (accessibleMemberConversations.length === 0) {
      return { canView: false, canEdit: false, deny: true };
    }

    // Если среди ВСЕХ живых бесед с этим fileId есть закрытая, недоступная по задаче/проекту
    // или не-проектная-канальная беседа, где у пользователя нет права записи (вкл. пересылку),
    // ставим жёсткое вето `immutable: true`, запрещающее перезапись общего файла in-place.
    const hasReadOnlyOrClosed = liveConversations.some(
      (row) =>
        row.entityClosed ||
        isDeniedRow(row) ||
        (!isProjectBoundChannel(row) && !canEditInNonProjectChannel(row)),
    );
    if (hasReadOnlyOrClosed) {
      return { canView: true, canEdit: false, deny: true, immutable: true };
    }

    const canEditNonProject = accessibleMemberConversations.some(
      (row) => !isProjectBoundChannel(row) && canEditInNonProjectChannel(row),
    );
    if (canEditNonProject) {
      return { canView: true, canEdit: true };
    }

    // Файл присутствует только в открытых проектных каналах: просмотр разрешён,
    // право редактирования (либо `immutable: true`) выносит `ProjectChannelFileAccess`.
    return { canView: true, canEdit: false, deny: true };
  }

  /**
   * Синхронно перепроверяет видимость задач для бесед `type === 'task'` (#1714):
   * возвращает идентификаторы задач, для которых `TASK_CHAT_READER` дал отказ.
   * При отсутствии порта (`canViewMany` и `canView`) действует fail-closed.
   */
  private async findDeniedTaskIds(
    memberConversations: readonly ChatFileConversationRow[],
    userId: string,
  ): Promise<Set<string>> {
    const denied = new Set<string>();
    const taskIds = [
      ...new Set(
        memberConversations
          .filter((row) => row.type === 'task' && typeof row.taskId === 'string')
          .map((row) => row.taskId as string),
      ),
    ];
    if (taskIds.length === 0) return denied;
    const taskChat = this.resolveTaskChat();
    const hasCanViewMany = typeof taskChat?.canViewMany === 'function';
    const hasCanView = typeof taskChat?.canView === 'function';
    // Fail-closed: без доступного read-порта задач запрещаем доступ ко всем задачам пачки.
    if (!hasCanViewMany && !hasCanView) return new Set(taskIds);
    const roles = this.resolveRoles();
    const permissions =
      typeof roles?.effectivePermissions === 'function'
        ? await roles.effectivePermissions(userId, undefined, { fresh: true })
        : [];
    const actor = { id: userId, permissions };
    if (hasCanViewMany) {
      const visible = await taskChat.canViewMany!(taskIds, actor);
      for (const taskId of taskIds) {
        if (!visible.has(taskId)) denied.add(taskId);
      }
      return denied;
    }
    const results = await Promise.all(
      taskIds.map(async (taskId) => ({ taskId, ok: await taskChat.canView!(taskId, actor) })),
    );
    for (const { taskId, ok } of results) {
      if (!ok) denied.add(taskId);
    }
    return denied;
  }

  /** Разрешает порт `TASK_CHAT_READER` из конструктора или контейнера NestJS. */
  private resolveTaskChat(): TaskChatReader | undefined {
    if (this.taskChat) return this.taskChat;
    if (!this.moduleRef) return undefined;
    try {
      return this.moduleRef.get<TaskChatReader>(TASK_CHAT_READER, { strict: false });
    } catch {
      return undefined;
    }
  }

  /**
   * Синхронно перепроверяет видимость проектов для проектных бесед (#2038):
   * закрывает окно гонки outbox после удаления участника из закрытого проекта (fail-closed).
   */
  private async findDeniedProjectIds(
    memberConversations: readonly ChatFileConversationRow[],
    userId: string,
  ): Promise<Set<string>> {
    const denied = new Set<string>();
    const projectIds = [
      ...new Set(
        memberConversations
          .filter((row) => isProjectConversationType(row.type) && typeof row.projectId === 'string')
          .map((row) => row.projectId as string),
      ),
    ];
    if (projectIds.length === 0) return denied;
    const projectChat = this.resolveProjectChat();
    if (typeof projectChat?.canView !== 'function') return new Set(projectIds);
    const roles = this.resolveRoles();
    const permissions =
      typeof roles?.effectivePermissions === 'function'
        ? await roles.effectivePermissions(userId, undefined, { fresh: true })
        : [];
    const actor = { id: userId, permissions };
    const results = await Promise.all(
      projectIds.map(async (projectId) => ({
        projectId,
        ok: await projectChat.canView(projectId, actor),
      })),
    );
    for (const { projectId, ok } of results) {
      if (!ok) denied.add(projectId);
    }
    return denied;
  }

  /** Разрешает порт `PROJECT_CHAT_READER` из конструктора или контейнера NestJS. */
  private resolveProjectChat(): ProjectChatReader | undefined {
    if (this.projectChat) return this.projectChat;
    if (!this.moduleRef) return undefined;
    try {
      return this.moduleRef.get<ProjectChatReader>(PROJECT_CHAT_READER, { strict: false });
    } catch {
      return undefined;
    }
  }

  /** Разрешает порт `ROLE_MEMBERSHIP_READER` из конструктора или контейнера NestJS. */
  private resolveRoles(): RoleMembershipReader | undefined {
    if (this.roles) return this.roles;
    if (!this.moduleRef) return undefined;
    try {
      return this.moduleRef.get<RoleMembershipReader>(ROLE_MEMBERSHIP_READER, { strict: false });
    } catch {
      return undefined;
    }
  }
}
