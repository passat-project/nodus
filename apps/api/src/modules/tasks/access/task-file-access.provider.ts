import { Inject, Injectable, Optional } from '@nestjs/common';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import type {
  FileAccessContributor,
  FileAccessDecision,
} from '../../../core/ports/file-access.port.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../../core/ports/role-membership.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { TaskAttachmentsRepository } from '../attachments/task-attachments.repository.js';
import { loadSecretProjectIdsFailClosed } from '../attachments/task-attachments-privacy.helper.js';
import { actorRoles, buildTaskAccessOptions, taskAccess } from './task-access.js';
import { TaskProjectRights } from './task-project-rights.js';
import { ViewerResolver, visibleTasksWhere } from './task-visibility.js';

/**
 * Контрибьютор прав доступа к файлам задач (`fileAccessContext = 'task'`, #495, Р3):
 * - просмотр разрешён, если пользователю видна хотя бы одна живая задача с этим файлом;
 * - редактирование в ONLYOFFICE (`canEdit`) разрешено, если есть видимая открытая
 *   задача с `canUploadAttachments === true` (постановщик, ответственный, соисполнитель,
 *   руководство проекта, `task.manage_any`);
 * - **`immutable: !canEdit`**: блокирует `isFileImmutable` в ONLYOFFICE-колбэке и при
 *   закрытии задачи, и при снятии соисполнителя с сохранённой видимостью;
 * - `deny: true` при отсутствии видимой живой задачи перекрывает `FileObject.ownerId`
 *   (ушедший/чужой автор файла получает 404);
 * - `textDenied` / `isTextDenied`: fail-closed при удалённой/конфиденциальной задаче,
 *   задаче непубличного типа (`nonPublicTaskTypeIds`) или задаче секретного проекта.
 */
@Injectable()
export class TaskFileAccess implements FileAccessContributor {
  /** Маркер контекста для реестра прав файлов (`FileAccessRegistry`). */
  static readonly fileAccessContext = 'task';
  readonly fileAccessContext = TaskFileAccess.fileAccessContext;

  constructor(
    private readonly attachments: TaskAttachmentsRepository,
    private readonly viewers: ViewerResolver,
    private readonly projectRights: TaskProjectRights,
    @Inject(ROLE_MEMBERSHIP_READER) private readonly membership: RoleMembershipReader,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
    @Optional() private readonly featureFlags?: FeatureFlagService,
    @Optional() @Inject(PROCESS_CATALOG_READER) private readonly catalog?: ProcessCatalogReader,
  ) {}

  async check(fileId: string, userId: string): Promise<FileAccessDecision | null> {
    const links = await this.attachments.findByFile(fileId);
    if (links.length === 0) return null;

    // Fail-closed при выключенном модуле задач (I10).
    if (this.featureFlags && !(await this.featureFlags.isEnabled('tasks'))) {
      return { canView: false, canEdit: false, deny: true, textDenied: true };
    }

    const alive = links.filter((link) => link.detachedAt === null && link.task.deletedAt === null);
    if (alive.length === 0) {
      return { canView: false, canEdit: false, deny: true, textDenied: true };
    }

    const textDenied = await this.computeTextDenied(links);
    const permissions = await this.membership.effectivePermissions(userId);
    const viewer = await this.viewers.resolve({ id: userId, permissions });
    const visibleIds = new Set(
      await this.attachments.findVisibleTaskIdsForFile(fileId, visibleTasksWhere(viewer, 'all')),
    );

    const visibleLinks = alive.filter((link) => visibleIds.has(link.task.id));
    if (visibleLinks.length === 0) {
      return { canView: false, canEdit: false, deny: true, textDenied };
    }

    let canEdit = false;
    for (const link of visibleLinks) {
      const baseRoles = actorRoles(link.task, userId);
      const roles = await this.projectRights.supplement(baseRoles, userId, link.task.projectId);
      const accessOpts =
        typeof this.projectRights.accessOptions === 'function'
          ? await this.projectRights.accessOptions({ id: userId, permissions }, link.task, viewer)
          : buildTaskAccessOptions(link.task, viewer);
      const access = taskAccess(roles, permissions, accessOpts);
      if (access.canUploadAttachments) {
        canEdit = true;
        break;
      }
    }

    return {
      canView: true,
      canEdit,
      immutable: !canEdit,
      textDenied,
    };
  }

  /** Фоновая проверка приватности для OCR и кэша текста (ADR-0050, fail-closed, включая откреплённые и удалённые задачи). */
  async isTextDenied(fileId: string, tx?: TransactionClient): Promise<boolean> {
    const denied = await this.textDeniedFileIds([fileId], tx);
    return denied.has(fileId);
  }

  /** Батчевая проверка приватности пачки файлов задач без N+1 (W11-08, ADR-0050, #1709). */
  async textDeniedFileIds(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Set<string>> {
    const unique = [...new Set(fileIds)];
    if (unique.length === 0) return new Set();
    const links = await this.attachments.findAllByFileIdsForStorage(unique, tx);
    if (links.length === 0) return new Set();
    const nonPublicTypeIds = await this.loadNonPublicTypeIds();
    const denied = new Set<string>();
    const projectIdsToCheck: string[] = [];
    for (const link of links) {
      const isNonPublicType =
        typeof link.task.typeId === 'string' && nonPublicTypeIds.has(link.task.typeId);
      if (
        link.detachedAt !== null ||
        link.task.deletedAt !== null ||
        link.task.confidential ||
        isNonPublicType
      ) {
        denied.add(link.fileId);
      } else if (link.task.projectId !== null) {
        projectIdsToCheck.push(link.task.projectId);
      }
    }
    if (projectIdsToCheck.length > 0) {
      const secretProjectIds = await loadSecretProjectIdsFailClosed(
        this.projects,
        projectIdsToCheck,
        tx,
      );
      for (const link of links) {
        if (link.task.projectId !== null && secretProjectIds.has(link.task.projectId)) {
          denied.add(link.fileId);
        }
      }
    }
    return denied;
  }

  /** Непубличные типы задач (`restricted` или `access.view !== null`, включая архивные). */
  private async loadNonPublicTypeIds(): Promise<ReadonlySet<string>> {
    const ids = this.catalog?.nonPublicTaskTypeIds
      ? await this.catalog.nonPublicTaskTypeIds()
      : this.catalog?.restrictedTaskTypeIds
        ? await this.catalog.restrictedTaskTypeIds()
        : [];
    return new Set(ids);
  }

  private async computeTextDenied(
    links: readonly {
      detachedAt: Date | null;
      task: {
        deletedAt: Date | null;
        confidential: boolean;
        projectId: string | null;
        typeId?: string;
      };
    }[],
    tx?: TransactionClient,
  ): Promise<boolean> {
    if (
      links.some(
        (link) =>
          link.detachedAt !== null || link.task.deletedAt !== null || link.task.confidential,
      )
    ) {
      return true;
    }
    const nonPublicTypeIds = await this.loadNonPublicTypeIds();
    if (
      nonPublicTypeIds.size > 0 &&
      links.some(
        (link) => typeof link.task.typeId === 'string' && nonPublicTypeIds.has(link.task.typeId),
      )
    ) {
      return true;
    }
    const secretProjectIds = await loadSecretProjectIdsFailClosed(
      this.projects,
      links.map((link) => link.task.projectId),
      tx,
    );
    return secretProjectIds.size > 0;
  }
}
