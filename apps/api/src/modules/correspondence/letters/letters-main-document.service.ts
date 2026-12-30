import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CORRESPONDENCE_EVENTS,
  ErrorCode,
  type AuthUser,
  type LetterDetail,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  FILE_OBJECT_READER,
  type FileObjectReader,
} from '../../../core/ports/file-object-reader.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  canRegisterLetters,
  canViewLetter,
  hasConfidentialRegistrarAccess,
  letterAccessOf,
} from '../access/letter-access.js';
import { isLetterHiddenBySecretProject } from '../access/letter-secret-project-access.js';
import { LetterAudienceService } from '../events/letter-audience.service.js';
import { LettersQueryService } from './letters-query.service.js';
import { LettersRepository } from './letters.repository.js';

/**
 * Выбор основного документа письма звездой («Основной документ письма» #56):
 * канцелярия, только до регистрации — после номер присвоен документу и выбор
 * заморожен. Кандидаты — файлы (вложения и PDF-копия тела `body_pdf`); текст
 * почты (`body`) кандидатом не является. Выбранный файл становится `main`,
 * прежний `main` — приложением; PDF-копия тела роль не меняет и становится
 * главным де-факто. Смена — история `letter_updated` (поле `mainDocument`).
 */
@Injectable()
export class LettersMainDocumentService {
  constructor(
    private readonly repo: LettersRepository,
    private readonly query: LettersQueryService,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(FILE_OBJECT_READER) private readonly files: FileObjectReader,
    @Optional() private readonly audience?: LetterAudienceService,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  /** `POST /letters/:id/main-document` — выбор основного документа звездой
   *  («Основной документ письма» #56): канцелярия, только до регистрации —
   *  после номер присвоен документу и выбор заморожен. Кандидаты — файлы
   *  (вложения и PDF-копия тела); текст почты кандидатом не является.
   *  Повтор того же выбора — не ошибка (идемпотентность). */
  async set(user: AuthUser, id: string, attachmentId: string): Promise<LetterDetail> {
    await this.query.visibleRow(user, id);
    if (!canRegisterLetters(user)) {
      throw new DomainException(ErrorCode.LETTER_NOT_EDITABLE, 'Letter is not editable');
    }
    await this.txRunner.run(async (tx) => {
      await this.repo.lock(tx, id);
      const fresh = await this.repo.findDetailById(id, tx);
      if (!fresh || fresh.deletedAt !== null) {
        throw DomainException.notFound('Letter not found');
      }
      if (await isLetterHiddenBySecretProject(user, fresh.projectId, this.projects, tx)) {
        throw DomainException.notFound('Letter not found');
      }
      // Перепроверяем видимость под замком строки с учётом участников.
      const freshParticipants =
        typeof this.repo.participants === 'function' ? await this.repo.participants(id, tx) : [];
      const participantIds = new Set(freshParticipants.map((p) => p.userId));
      if (!canViewLetter(user, fresh, participantIds)) {
        throw DomainException.notFound('Letter not found');
      }
      if (
        fresh.registeredAt !== null ||
        (fresh.direction === 'outgoing' && fresh.systemState !== 'backlog')
      ) {
        throw new DomainException(ErrorCode.LETTER_NOT_EDITABLE, 'Main document is frozen');
      }
      // Для черновика исходящего менять основной документ вправе только автор/участник обсуждения
      // (`canEditFiles`), для входящего — регистратор с полномочиями на это письмо.
      if (fresh.direction === 'outgoing') {
        const isParticipant = participantIds.has(user.id) || fresh.addresseeId === user.id;
        const isDiscussionMember = freshParticipants.some(
          (p) => p.userId === user.id && p.role === 'participant',
        );
        if (!letterAccessOf(user, fresh, isParticipant, isDiscussionMember).canEditFiles) {
          throw new DomainException(ErrorCode.LETTER_NOT_EDITABLE, 'Main document is not editable');
        }
      } else if (!hasConfidentialRegistrarAccess(user, fresh)) {
        throw new DomainException(ErrorCode.LETTER_NOT_EDITABLE, 'Main document is not editable');
      }
      // Читаем вложения и вычисляем роли строго под FOR UPDATE (защита от гонки смены main).
      const attachments = await this.repo.attachments(id, tx);
      const target = attachments.find((a) => a.id === attachmentId);
      if (
        !target ||
        target.inline ||
        (target.role !== 'attachment' && target.role !== 'body_pdf' && target.role !== 'main')
      ) {
        throw new DomainException(
          ErrorCode.VALIDATION_FAILED,
          'Attachment is not a main document candidate',
        );
      }
      const mainBefore = attachments.find((a) => a.role === 'main') ?? null;
      const bodyPdfBefore = attachments.find((a) => a.role === 'body_pdf') ?? null;
      const effectiveBefore = mainBefore ?? bodyPdfBefore;
      if (effectiveBefore?.id === target.id) {
        return;
      }
      const promoteId = target.role === 'attachment' ? target.id : undefined;
      const demoteIds = mainBefore ? [mainBefore.id] : [];
      await this.repo.setMainRoles(tx, id, { promoteId, demoteIds });
      const fileIdsForNames = [...(effectiveBefore ? [effectiveBefore.fileId] : []), target.fileId];
      const names = new Map(
        (await this.files.refs(fileIdsForNames, tx)).map((f) => [f.id, f.name]),
      );
      const displayName = (a: (typeof attachments)[number]): string =>
        a.role === 'body_pdf' ? 'Текст письма.pdf' : (names.get(a.fileId) ?? 'Документ');
      const routing = this.audience ? await this.audience.routingFor(fresh, tx) : {};
      await this.eventBus.emit(
        tx,
        CORRESPONDENCE_EVENTS.LETTER_UPDATED,
        {
          letterId: id,
          changes: [
            {
              field: 'mainDocument',
              from: effectiveBefore ? displayName(effectiveBefore) : null,
              to: displayName(target),
            },
          ],
          ...routing,
        },
        { actorId: user.id, aggregateType: 'letter', aggregateId: id },
      );
    });
    return this.query.detail(user, id);
  }
}
