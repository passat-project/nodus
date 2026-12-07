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
import { canViewLetter } from '../access/letter-access.js';
import { LetterAttachmentsRepository } from '../letters/letter-attachments.repository.js';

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
    // Конфиденциальное вложение не читает ИИ ни при каком режиме (граница
    // эпика #889): право/участие даёт просмотр в портале, но не текст агенту.
    const textDenied = alive.some((letter) => letter.confidential);
    const visible = alive.some((letter) =>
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
   * Фоновая проверка приватности файла письма (#1246, ADR-0050):
   * запрещает фоновый OCR и кэш текста, если файл принадлежит конфиденциальному
   * или уже удалённому письму.
   */
  async isTextDenied(fileId: string, tx?: TransactionClient): Promise<boolean> {
    const letters = await this.attachments.visibilityByFile(fileId, tx);
    if (letters.length === 0) return false;
    const alive = letters.filter((letter) => letter.deletedAt === null);
    if (alive.length === 0) return true;
    return alive.some((letter) => letter.confidential);
  }
}
