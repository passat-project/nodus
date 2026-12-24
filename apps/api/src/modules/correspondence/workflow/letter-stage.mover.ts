import { Inject, Injectable, Optional } from '@nestjs/common';
import { CORRESPONDENCE_EVENTS, ErrorCode, type LetterStageChangedPayload } from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  FILE_OBJECT_READER,
  type FileObjectReader,
} from '../../../core/ports/file-object-reader.port.js';
import { companyDate } from '../../../core/time/company-time.js';
import type {
  WorkflowEntityStage,
  WorkflowStageChangeMeta,
} from '../../../core/ports/workflow-entity.port.js';
import {
  COUNTERPARTY_READER,
  type CounterpartyReader,
} from '../../crm/ports/counterparty-reader.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { LetterAudienceService } from '../events/letter-audience.service.js';
import { assertProjectMembersMasked } from '../letters/letter-outgoing.helpers.js';
import type { LetterDetailRow } from '../letters/letter-row.js';
import { LettersRepository } from '../letters/letters.repository.js';

/**
 * Смена стадии письма (#55, Р1/Р5; #464 — исходящие): денормализация
 * `system_state` и `stage_outcome`, проверка наличия документа и готовности
 * PDF при выходе исходящего из черновика, сброс подписи при возврате в черновик,
 * регистрационные поля и `letter_registered`, `letter_sent`,
 * `letter_closed_unregistered`.
 */
@Injectable()
export class LetterStageMover {
  constructor(
    private readonly letters: LettersRepository,
    private readonly eventBus: EventBus,
    @Optional() @Inject(FILE_OBJECT_READER) private readonly files?: FileObjectReader,
    @Optional() private readonly audience?: LetterAudienceService,
    @Optional() @Inject(COUNTERPARTY_READER) private readonly counterparties?: CounterpartyReader,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  async apply(
    tx: TransactionClient,
    letter: LetterDetailRow,
    target: WorkflowEntityStage,
    actorId: string | null,
    meta: WorkflowStageChangeMeta,
  ): Promise<void> {
    const numbering = meta.numbering;
    // Страховка Р3: номер не выдаётся зарегистрированному письму — даже если
    // будущий маршрут вернёт его в «Новое» с кнопкой регистрации.
    if (numbering && letter.registeredAt !== null) {
      throw new DomainException(
        ErrorCode.LETTER_ALREADY_REGISTERED,
        'Letter is already registered',
        { regNumber: letter.regNumber },
      );
    }

    // Перед регистрацией перепроверяем, что указанные контрагент и подписант не были удалены (в той же `tx`).
    if (numbering && this.counterparties) {
      if (letter.counterpartyId) {
        const refs = await this.counterparties.refs([letter.counterpartyId], tx);
        if (refs.length === 0) {
          throw new DomainException(
            ErrorCode.VALIDATION_FAILED,
            'Указанный контрагент не найден в справочнике',
            { counterpartyId: letter.counterpartyId },
          );
        }
      }
      if (letter.signerId) {
        const contacts = await this.counterparties.contactRefs([letter.signerId], tx);
        if (contacts.length === 0) {
          throw new DomainException(
            ErrorCode.VALIDATION_FAILED,
            'Указанный подписант не найден в справочнике',
            { signerId: letter.signerId },
          );
        }
      }
    }

    // Выход исходящего из черновика (`backlog` → `active`, #464): требуем
    // основной документ и готовую PDF-копию (если основной — офисный файл).
    if (
      letter.direction === 'outgoing' &&
      letter.systemState === 'backlog' &&
      target.systemState === 'active'
    ) {
      const attachments = await this.letters.attachments(letter.id, tx);
      const main = attachments.find((a) => a.role === 'main');
      if (!main) {
        throw new DomainException(
          ErrorCode.LETTER_DOCUMENT_REQUIRED,
          'Main document is required before sending outgoing letter to workflow',
        );
      }
      if (this.files?.pdfStatus) {
        const pdfStatus = await this.files.pdfStatus(main.fileId);
        if (pdfStatus === 'pending' || pdfStatus === 'failed') {
          await this.files.ensurePdfQueued?.(main.fileId).catch(() => undefined);
          throw new DomainException(
            ErrorCode.LETTER_PDF_NOT_READY,
            'PDF copy of main document is not ready yet',
            { fileId: main.fileId, status: pdfStatus },
            409,
          );
        }
      }
    }

    const returnedToDraft =
      letter.direction === 'outgoing' &&
      letter.systemState !== 'backlog' &&
      target.systemState === 'backlog';
    const closedWithReason =
      target.systemState === 'closed' &&
      (target.code === 'not_registered' ||
        target.code === 'annulled' ||
        target.outcome === 'cancelled');
    // Подстраховка записи подписи при входе исходящего в «На регистрацию»
    // (например, при завершении раунда кворума `any` без явного `confirmActor`).
    // При закрытии кворума снятием участника сохраняем автора последней отметки.
    const implicitSignerId = meta.lastPressedUserId ?? actorId;
    const implicitPaperSign =
      letter.direction === 'outgoing' &&
      target.code === 'on_registration' &&
      letter.signedById === null &&
      implicitSignerId !== null;
    // При неявной записи подписанта проверяем членство в секретном проекте (BIZ-06.1).
    if (implicitPaperSign && letter.projectId) {
      await assertProjectMembersMasked(this.projects, letter.projectId, [implicitSignerId], tx);
    }

    const data: Prisma.LetterUncheckedUpdateInput = {
      stageId: target.id,
      systemState: target.systemState,
      stageOutcome: target.outcome ?? null,
      stateChangedAt: new Date(),
      ...(returnedToDraft ? { signedById: null, signedAt: null, signMethod: null } : {}),
      ...(implicitPaperSign
        ? { signedById: implicitSignerId, signedAt: new Date(), signMethod: 'paper' }
        : {}),
      ...(closedWithReason && meta.comment ? { closedReason: meta.comment } : {}),
      ...(numbering
        ? {
            regNumber: numbering.display,
            regSeriesId: numbering.seriesId,
            regYear: numbering.year,
            regSeq: numbering.seq,
            regDate: new Date(`${companyDate(numbering.assignedAt)}T00:00:00.000Z`),
            registeredAt: numbering.assignedAt,
            registrarId: actorId,
          }
        : {}),
    };
    await this.letters.update(tx, letter.id, data);

    const needFresh =
      Boolean(this.audience) || (letter.direction === 'outgoing' && target.code === 'sent');
    const freshAfterUpdate = (needFresh && typeof this.letters.findDetailById === 'function'
      ? await this.letters.findDetailById(letter.id, tx)
      : null) ?? {
      ...letter,
      systemState: target.systemState,
      registeredAt: numbering ? numbering.assignedAt : letter.registeredAt,
      registrarId: numbering ? actorId : letter.registrarId,
    };
    const routing = this.audience ? await this.audience.routingFor(freshAfterUpdate, tx) : {};

    const stageChanged: LetterStageChangedPayload = {
      letterId: letter.id,
      fromStageId: letter.stageId,
      toStageId: target.id,
      toStageCode: target.code ?? null,
      toStageName: target.name,
      fromState: letter.systemState as LetterStageChangedPayload['fromState'],
      toState: target.systemState as LetterStageChangedPayload['toState'],
      toStageOutcome: (target.outcome ?? null) as LetterStageChangedPayload['toStageOutcome'],
      transitionId: meta.transitionId,
      cause: meta.cause === 'transition' ? 'transition' : 'migration',
      ...(meta.recordId ? { recordId: meta.recordId } : {}),
      ...(meta.transitionName ? { transitionName: meta.transitionName } : {}),
      ...(meta.fromStageName ? { fromStageName: meta.fromStageName } : {}),
      ...(meta.comment ? { comment: meta.comment } : {}),
      ...(meta.commentLabel ? { commentLabel: meta.commentLabel } : {}),
      ...routing,
    };
    await this.eventBus.emit(tx, CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED, stageChanged, {
      actorId,
      aggregateType: 'letter',
      aggregateId: letter.id,
    });

    // Окно регистрации/перехода могло включить/снять «Конфиденциально» или привязать письмо к проекту
    // (#461, #1275, #1709): PATCH-путь эмитит `letter_updated` сам, а смена стадии — нет.
    const confidential = meta.fieldChanges?.confidential;
    const confidentialChanged = Boolean(
      confidential &&
      typeof confidential.to === 'boolean' &&
      confidential.to !== Boolean(confidential.from),
    );
    const projectChange = meta.fieldChanges?.projectId;
    const projectChanged = Boolean(
      projectChange && String(projectChange.from ?? '') !== String(projectChange.to ?? ''),
    );
    if (confidentialChanged || projectChanged) {
      const changes: Array<{ field: string; from: unknown; to: unknown }> = [];
      if (confidentialChanged && confidential) {
        changes.push({
          field: 'confidential',
          from: Boolean(confidential.from),
          to: confidential.to,
        });
      }
      if (projectChanged && projectChange) {
        changes.push({
          field: 'projectId',
          from: projectChange.from ?? null,
          to: projectChange.to ?? null,
        });
      }
      await this.eventBus.emit(
        tx,
        CORRESPONDENCE_EVENTS.LETTER_UPDATED,
        {
          letterId: letter.id,
          changes,
          ...(confidentialChanged && confidential ? { confidential: confidential.to } : {}),
          fileIds: await this.letters.fileIds(letter.id, tx),
          ...routing,
        },
        { actorId, aggregateType: 'letter', aggregateId: letter.id },
      );
    }

    // Событие регистрации: у входящего есть адресат, у исходящего (#464) —
    // `addresseeId: null`, а корреспондент может быть задан.
    if (
      numbering &&
      actorId &&
      (letter.direction === 'outgoing' || (letter.counterpartyId && letter.addresseeId))
    ) {
      let replyToLetterId: string | null = null;
      let replyToResolverId: string | null = null;
      if (letter.direction === 'outgoing') {
        const replyRef = await this.letters.replyTo(letter.id, tx);
        if (replyRef) {
          replyToLetterId = replyRef.id;
          const parent = await this.letters.findDetailById(replyRef.id, tx);
          const candidateResolverId = parent?.resolverId ?? null;
          if (candidateResolverId) {
            if (!letter.confidential) {
              replyToResolverId = candidateResolverId;
            } else {
              // Для конфиденциального исходящего не раскрываем факт и номер
              // ответа расписавшему входящего, если он вне круга участников.
              const members = await this.letters.participants(letter.id, tx);
              const inCircle =
                letter.createdBy === candidateResolverId ||
                freshAfterUpdate.signedById === candidateResolverId ||
                actorId === candidateResolverId ||
                members.some((m) => m.userId === candidateResolverId);
              if (inCircle) replyToResolverId = candidateResolverId;
            }
          }
        }
      }
      const regAttachments = await this.letters.attachments(letter.id, tx);
      const regFileIds = [...new Set(regAttachments.map((a) => a.fileId))];
      await this.eventBus.emit(
        tx,
        CORRESPONDENCE_EVENTS.LETTER_REGISTERED,
        {
          letterId: letter.id,
          typeId: letter.typeId,
          direction: letter.direction,
          regNumber: numbering.display,
          registeredAt: numbering.assignedAt.toISOString(),
          counterpartyId: letter.counterpartyId,
          signerId: letter.signerId,
          addresseeId: letter.addresseeId,
          registrarId: actorId,
          projectId: letter.projectId,
          fileIds: regFileIds,
          ...(replyToLetterId ? { replyToLetterId } : {}),
          ...(replyToResolverId ? { replyToResolverId } : {}),
          ...routing,
        },
        { actorId, aggregateType: 'letter', aggregateId: letter.id },
      );
    }
    if (letter.direction === 'outgoing' && target.code === 'sent') {
      const sentEmails = freshAfterUpdate.sentToEmails as { to?: string[]; cc?: string[] } | null;
      await this.eventBus.emit(
        tx,
        CORRESPONDENCE_EVENTS.LETTER_SENT,
        {
          letterId: letter.id,
          regNumber: freshAfterUpdate.regNumber,
          sentAt: (freshAfterUpdate.sentAt ?? new Date()).toISOString(),
          sendMethodId: freshAfterUpdate.sendMethodId,
          viaEmail: Boolean(sentEmails?.to?.length),
          ...(sentEmails?.to?.length ? { toEmails: sentEmails.to } : {}),
          messageId: freshAfterUpdate.mailMessageId ?? null,
          authorId: freshAfterUpdate.createdBy,
          ...routing,
        },
        { actorId, aggregateType: 'letter', aggregateId: letter.id },
      );
    }
    if (target.code === 'not_registered') {
      const regRouting = this.audience ? await this.audience.registrarsRouting(tx) : {};
      await this.eventBus.emit(
        tx,
        CORRESPONDENCE_EVENTS.LETTER_CLOSED_UNREGISTERED,
        { letterId: letter.id, ...regRouting },
        { actorId, aggregateType: 'letter', aggregateId: letter.id },
      );
    }
  }
}
