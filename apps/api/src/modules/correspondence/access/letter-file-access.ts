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
import { canViewConfidential, canViewLetter } from '../access/letter-access.js';
import { LetterAttachmentsRepository } from '../letters/letter-attachments.repository.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';

/**
 * Контрибьютор прав файлов писем (#55, B5/F1; #464 — заморозка черновика):
 * файл виден, если видимо письмо, в котором он лежит. Правка в ONLYOFFICE
 * разрешена только в черновике исходящего автору и участникам обсуждения.
 */
@Injectable()
export class LetterFileAccess implements FileAccessContributor {
  /** Маркер контекста для реестра прав файлов. */
  static readonly fileAccessContext = 'letter';
  readonly fileAccessContext = LetterFileAccess.fileAccessContext;

  constructor(
    private readonly attachments: LetterAttachmentsRepository,
    @Inject(ROLE_MEMBERSHIP_READER) private readonly membership: RoleMembershipReader,
    @Optional() private readonly featureFlags?: FeatureFlagService,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  async check(fileId: string, userId: string): Promise<FileAccessDecision | null> {
    const letters = await this.attachments.visibilityByFile(fileId);
    if (letters.length === 0) return null;
    // SEC-14 (I10): при отключённом модуле корреспонденции вложения писем закрываются (fail-closed).
    if (this.featureFlags && !(await this.featureFlags.isEnabled('correspondence'))) {
      return { canView: false, canEdit: false, deny: true, textDenied: true };
    }
    const permissions = await this.membership.effectivePermissions(userId);
    // Надгробие (удалённое спам-письмо, Р13) не видно никому: строки БД
    // остаются, пока хранилище чистится best-effort, — файл закрыт и для
    // загрузившего.
    const alive = letters.filter((letter) => letter.deletedAt === null);
    if (alive.length === 0) return { canView: false, canEdit: false, deny: true };
    // Конфиденциальное вложение или вложение письма секретного проекта не читает ИИ (ADR-0050, fail-closed).
    let textDenied = alive.some((letter) => letter.confidential);
    if (!textDenied) {
      const projectIds = [
        ...new Set(alive.map((l) => l.projectId).filter((id): id is string => Boolean(id))),
      ];
      if (projectIds.length > 0) {
        if (!this.projects) {
          textDenied = true;
        } else {
          const states = await this.projects.knowledgeStates(projectIds);
          textDenied = projectIds.some((id) => {
            const state = states.get(id);
            return !state || state.visibility === 'secret';
          });
        }
      }
    }
    // Письма закрытого проекта доступны только участникам проекта (или `correspondence.view_confidential`, #2038).
    let hiddenProjects: ReadonlySet<string> = new Set();
    if (
      !canViewConfidential({ permissions }) &&
      alive.some((letter) => Boolean(letter.projectId)) &&
      this.projects
    ) {
      const scope =
        typeof this.projects.freshViewScopeFor === 'function'
          ? await this.projects.freshViewScopeFor({ id: userId, permissions })
          : typeof this.projects.viewScopeFor === 'function'
            ? await this.projects.viewScopeFor({ id: userId, permissions })
            : null;
      hiddenProjects = new Set(scope?.hiddenProjectIds ?? []);
    }
    const visible = alive.some(
      (letter) =>
        (!letter.projectId || !hiddenProjects.has(letter.projectId)) &&
        canViewLetter({ id: userId, permissions }, letter, new Set(letter.participants)),
    );
    // deny — вето поверх владения файлом (#461): загрузивший скан не читает
    // файл письма, которое ему больше не видно (конфиденциальность, чужой
    // круг участников), — иначе `ownerId` в движке просмотра обходил бы
    // видимость. Заморозка (#464): правка Word в ONLYOFFICE разрешена ТОЛЬКО
    // для черновика исходящего (`backlog`) автору и участникам обсуждения;
    // выход из черновика замораживает файл (`immutable: true`), возврат — размораживает.
    if (!visible) return { canView: false, canEdit: false, deny: true, textDenied };
    const editableDraft = alive.some(
      (letter) =>
        letter.direction === 'outgoing' &&
        letter.systemState === 'backlog' &&
        (letter.createdBy === userId || letter.discussionParticipants.includes(userId)),
    );
    if (editableDraft) {
      return { canView: true, canEdit: true, immutable: false, textDenied };
    }
    return { canView: true, canEdit: false, immutable: true, textDenied };
  }

  /**
   * Фоновая проверка приватности файла письма (#1246, ADR-0050, #1709):
   * запрещает фоновый OCR и кэш текста, если файл принадлежит конфиденциальному,
   * удалённому письму или письму секретного проекта.
   */
  async isTextDenied(fileId: string, tx?: TransactionClient): Promise<boolean> {
    const denied = await this.textDeniedFileIds([fileId], tx);
    return denied.has(fileId);
  }

  /** Батчевая проверка приватности пачки файлов писем без N+1 (W11-08, ADR-0050, #1709). */
  async textDeniedFileIds(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Set<string>> {
    const unique = [...new Set(fileIds)];
    if (unique.length === 0) return new Set();
    const rows =
      typeof this.attachments.textPrivacyByFileIds === 'function'
        ? await this.attachments.textPrivacyByFileIds(unique, tx)
        : (
            await Promise.all(
              unique.map(async (id) =>
                (await this.attachments.visibilityByFile(id, tx)).map((l) => ({
                  fileId: id,
                  deletedAt: l.deletedAt,
                  confidential: l.confidential,
                  projectId: l.projectId ?? null,
                })),
              ),
            )
          ).flat();
    if (rows.length === 0) return new Set();
    const byFile = new Map<string, typeof rows>();
    for (const row of rows) {
      const list = byFile.get(row.fileId) ?? [];
      list.push(row);
      byFile.set(row.fileId, list);
    }
    const denied = new Set<string>();
    const projectIdsToCheck: string[] = [];
    for (const [fileId, list] of byFile) {
      const alive = list.filter((l) => l.deletedAt === null);
      if (alive.length === 0 || alive.some((l) => l.confidential)) {
        denied.add(fileId);
      } else {
        for (const l of alive) {
          if (l.projectId) projectIdsToCheck.push(l.projectId);
        }
      }
    }
    if (projectIdsToCheck.length > 0) {
      if (!this.projects) {
        for (const [fileId, list] of byFile) {
          if (list.some((l) => l.deletedAt === null && l.projectId)) denied.add(fileId);
        }
      } else {
        const uniqueProjects = [...new Set(projectIdsToCheck)];
        const states = await this.projects.knowledgeStates(uniqueProjects, tx);
        for (const [fileId, list] of byFile) {
          if (denied.has(fileId)) continue;
          const hasSecretProject = list.some((l) => {
            if (l.deletedAt !== null || !l.projectId) return false;
            const state = states.get(l.projectId);
            return !state || state.visibility === 'secret';
          });
          if (hasSecretProject) denied.add(fileId);
        }
      }
    }
    return denied;
  }
}
