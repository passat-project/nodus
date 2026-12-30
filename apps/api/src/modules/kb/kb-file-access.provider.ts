import { Inject, Injectable, Optional } from '@nestjs/common';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { FeatureFlagService } from '../../core/feature-flags/feature-flag.service.js';
import type {
  FileAccessContributor,
  FileAccessDecision,
} from '../../core/ports/file-access.port.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../core/ports/role-membership.port.js';
import { AiPrivacyContext } from '../../core/privacy/ai-privacy-context.js';
import { PROJECT_READER, type ProjectReader } from '../projects/ports/project-reader.port.js';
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
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  /** Проверяет права пользователя `userId` на просмотр файла `fileId` в контексте БЗ. */
  async check(fileId: string, userId: string): Promise<FileAccessDecision | null> {
    const bindings = await this.repository.findPageBindingsByFileId(fileId);
    if (bindings.length === 0) return null;

    if (!(await this.featureFlags.isEnabled('kb'))) {
      return { canView: false, canEdit: false, deny: true, textDenied: true };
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

    const cloudRestricted =
      AiPrivacyContext.shouldExcludeConfidential() &&
      bindings.some((binding) => binding.space.readMode === 'restricted');
    const textDenied =
      cloudRestricted ||
      (await this.evaluateTextDenied(new Map([[fileId, bindings]]), ancestorsByPage)).has(fileId);
    if (!canView) {
      return {
        canView: false,
        canEdit: false,
        deny: true,
        ...(textDenied ? { textDenied: true } : {}),
      };
    }
    return {
      canView: true,
      canEdit: false,
      immutable: true,
      ...(textDenied ? { textDenied: true } : {}),
    };
  }

  /**
   * Фоновая проверка приватности текста файла БЗ (ADR-0050, fail-closed, #1709):
   * запрещает OCR и хранение/выдачу текста ИИ для файлов секретных проектов, архивных БЗ,
   * черновиков, архивных статей и статей под неопубликованными предками.
   */
  async isTextDenied(fileId: string, tx?: TransactionClient): Promise<boolean> {
    const denied = await this.textDeniedFileIds([fileId], tx);
    return denied.has(fileId);
  }

  /** Батчево определяет подмножество `fileIds`, запрещённых к OCR/текстовой индексации (ADR-0050, #1709). */
  async textDeniedFileIds(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Set<string>> {
    const unique = [...new Set(fileIds)];
    if (unique.length === 0) return new Set();
    const byFile =
      typeof this.repository.findPageBindingsByFileIds === 'function'
        ? await this.repository.findPageBindingsByFileIds(unique, tx)
        : new Map(
            (
              await Promise.all(
                unique.map(
                  async (id) =>
                    [id, await this.repository.findPageBindingsByFileId(id, tx)] as const,
                ),
              )
            ).filter(([, list]) => list.length > 0),
          );
    if (byFile.size === 0) return new Set();
    if (!(await this.featureFlags.isEnabled('kb'))) {
      return new Set(byFile.keys());
    }
    const allPageIds = [
      ...new Set([...byFile.values()].flatMap((list) => list.map((b) => b.pageId))),
    ];
    const ancestorsByPage = await this.repository.findPageAncestorsByIds(allPageIds, tx);
    return this.evaluateTextDenied(byFile, ancestorsByPage, tx);
  }

  /** Вычисляет множество `fileId` с вето `textDenied` по предзагруженным привязкам и предкам (fail-closed). */
  private async evaluateTextDenied(
    byFile: ReadonlyMap<
      string,
      readonly {
        pageId: string;
        status: string;
        space: { kind: string; projectId: string | null; archivedAt: Date | null };
      }[]
    >,
    ancestorsByPage: ReadonlyMap<string, readonly { status: string }[]>,
    tx?: TransactionClient,
  ): Promise<Set<string>> {
    const projectIds = [
      ...new Set(
        [...byFile.values()]
          .flatMap((list) => list)
          .filter((b) => b.space.kind === 'project' || b.space.projectId !== null)
          .map((b) => b.space.projectId)
          .filter((id): id is string => id !== null),
      ),
    ];
    const projectStates =
      projectIds.length > 0 && this.projects
        ? await this.projects.knowledgeStates(projectIds, tx)
        : new Map<string, { status: string; visibility: 'open' | 'secret'; name: string }>();

    const denied = new Set<string>();
    for (const [fileId, bindings] of byFile) {
      const isDenied = bindings.some((binding) => {
        if (binding.space.archivedAt) return true;
        if (binding.status !== 'published') return true;
        const ancestors = ancestorsByPage.get(binding.pageId) ?? [];
        if (ancestors.some((ancestor) => ancestor.status !== 'published')) return true;
        if (binding.space.kind === 'project' || binding.space.projectId) {
          if (!binding.space.projectId || !this.projects) return true;
          const state = projectStates.get(binding.space.projectId);
          // Fail-closed: отсутствующий, секретный или архивный проект (или выключенный флаг `projects`).
          if (!state || state.visibility === 'secret' || state.status === 'archived') return true;
        }
        return false;
      });
      if (isDenied) denied.add(fileId);
    }
    return denied;
  }
}
