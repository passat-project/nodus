import { Inject, Injectable } from '@nestjs/common';

import { FeatureFlagService } from '../../core/feature-flags/feature-flag.service.js';
import type {
  FileAccessContributor,
  FileAccessDecision,
} from '../../core/ports/file-access.port.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../core/ports/role-membership.port.js';
import { KbAccessRepository } from './kb-access.repository.js';
import { KbAccessService } from './kb-access.service.js';

/**
 * Контрибьютор прав доступа к файлам статей модуля «База знаний» (#1208, ADR-0013).
 *
 * Правила:
 * - если файл НЕ привязан ни к одной статье (`kb_page_files`), возвращает `null`,
 *   чтобы не блокировать файлы чата, писем и задач;
 * - если файл привязан к статьям БЗ, доступ даётся только при наличии права чтения
 *   хотя бы одной связанной статьи (`canView: true, canEdit: false, immutable: true`);
 * - при отсутствии доступа или выключенном флаге `kb` возвращает явный `deny: true`
 *   поверх `owner_id`, чтобы исключённый из секретного проекта автор не мог открыть файл.
 */
@Injectable()
export class KbFileAccessContributor implements FileAccessContributor {
  /** Маркер контекста для реестра `FileAccessRegistry`. */
  static readonly fileAccessContext = 'kb';
  readonly fileAccessContext = KbFileAccessContributor.fileAccessContext;

  constructor(
    private readonly repository: KbAccessRepository,
    private readonly access: KbAccessService,
    private readonly featureFlags: FeatureFlagService,
    @Inject(ROLE_MEMBERSHIP_READER) private readonly roles: RoleMembershipReader,
  ) {}

  /** Проверяет права пользователя `userId` на просмотр файла `fileId` в контексте БЗ. */
  async check(fileId: string, userId: string): Promise<FileAccessDecision | null> {
    const bindings = await this.repository.findPageBindingsByFileId(fileId);
    if (bindings.length === 0) return null;

    if (!(await this.featureFlags.isEnabled('kb'))) {
      return { canView: false, canEdit: false, deny: true };
    }

    const permissions = await this.roles.effectivePermissions(userId);
    const uniqueSpaces = [...new Map(bindings.map((item) => [item.space.id, item.space])).values()];
    const accessBySpace = await this.access.resolveSpacesAccess(
      uniqueSpaces,
      { id: userId, permissions },
      { fresh: true },
    );

    const ancestorsByPage = await this.repository.findPageAncestorsByIds(
      bindings.map((item) => item.pageId),
    );
    const canView = bindings.some((binding) => {
      const spaceAccess = accessBySpace.get(binding.space.id);
      if (!spaceAccess || !this.access.canReadPage(binding, spaceAccess, userId)) return false;
      const ancestors = ancestorsByPage.get(binding.pageId) ?? [];
      return ancestors.every((ancestor) => this.access.canReadPage(ancestor, spaceAccess, userId));
    });

    if (!canView) return { canView: false, canEdit: false, deny: true };
    return { canView: true, canEdit: false, immutable: true };
  }
}
