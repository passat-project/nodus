import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CORRESPONDENCE_EVENTS,
  DELIVERY_METHOD_DICTIONARY_CODE,
  ErrorCode,
  OUTGOING_FIELD_IDS,
  Permission,
  type TransitionFormInput,
} from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  FILE_OBJECT_READER,
  type FileObjectReader,
} from '../../../core/ports/file-object-reader.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import type {
  WorkflowActor,
  WorkflowFormApplied,
} from '../../../core/ports/workflow-entity.port.js';
import {
  DICTIONARY_READER,
  type DictionaryReader,
} from '../../dictionaries/ports/dictionary-reader.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { WORKFLOW_PRESS, type WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import { LetterAudienceService } from '../events/letter-audience.service.js';
import {
  assertProjectMembersMasked,
  roundParticipantIdsFromCustomFields,
} from '../letters/letter-outgoing.helpers.js';
import type { LetterDetailRow } from '../letters/letter-row.js';
import { LettersRepository } from '../letters/letters.repository.js';
import { LetterOutgoingMailService } from '../mail/letter-outgoing-mail.service.js';

/** Потолок суммарного размера вложений в исходящем email (50 МБ, ADR-0035 Р7). */
const MAX_EMAIL_ATTACHMENTS_BYTES = 50 * 1024 * 1024;

/**
 * Применение секций окон переходов исходящего письма (#464):
 * - `confirmActor` — фиксация подписавшего, даты и способа подписи («На бумаге»;
 *   «Электронная подпись» зарезервирована до #466);
 * - `deliveryMail` — проверка регистрации, настроенной почты, скана бумажной
 *   подписи и размера вложений; запись адресатов и сброс прежней ошибки;
 * - `deliveryOther` — проверка способа отправки в словаре `delivery-method` и
 *   запись даты/способа/примечания;
 * - синхронизация атрибутов `approvers`/`signers` в `letter_participants` (`round`).
 */
@Injectable()
export class LetterOutgoingFormApplier {
  constructor(
    private readonly letters: LettersRepository,
    private readonly eventBus: EventBus,
    private readonly outgoingMail: LetterOutgoingMailService,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Inject(DICTIONARY_READER) private readonly dictionaries: DictionaryReader,
    @Inject(FILE_OBJECT_READER) private readonly files: FileObjectReader,
    @Optional() private readonly audience?: LetterAudienceService,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
    @Optional() @Inject(WORKFLOW_PRESS) private readonly press?: WorkflowPress,
  ) {}

  /** Применяет исходящие секции окна перехода в транзакции адаптера. */
  async apply(
    tx: TransactionClient,
    letter: LetterDetailRow,
    actor: WorkflowActor,
    input: TransitionFormInput,
    formFields: WorkflowFormApplied['fields'],
    changedCustomFieldIds: readonly string[],
    pressCompletion = false,
    lastPressedUserId?: string,
  ): Promise<void> {
    if (
      letter.direction === 'outgoing' &&
      (changedCustomFieldIds.includes(OUTGOING_FIELD_IDS.approvers) ||
        changedCustomFieldIds.includes(OUTGOING_FIELD_IDS.signers))
    ) {
      const fresh = (await this.letters.findDetailById(letter.id, tx)) ?? letter;
      const nextRoundIds = roundParticipantIdsFromCustomFields(
        fresh.customFields as Record<string, unknown> | null,
      );
      // BIZ-06.1: новые согласующие/подписанты обязаны состоять в секретном проекте письма.
      if (fresh.projectId && nextRoundIds.length > 0) {
        await assertProjectMembersMasked(this.projects, fresh.projectId, nextRoundIds, tx, actor);
      }
      const diff = await this.letters.replaceParticipants(tx, letter.id, 'round', nextRoundIds);
      if (diff.added.length > 0 || diff.removed.length > 0) {
        // Живой состав раунда сбора (#965): сначала добавляем новых, потом снимаем
        // старых (как в letter-mutation.helpers.ts) — иначе при замене последнего
        // участника `syncRemoved` отменит или закроет раунд до прихода замены.
        if (this.press) {
          for (const userId of diff.added) {
            await this.press.syncAdded(tx, 'letter', letter.id, userId);
          }
          if (diff.removed.length > 0) {
            // Внутри `applyWindowForm` активного перехода не запускаем рекурсивный автопереход.
            await this.press.syncRemoved(tx, 'letter', letter.id, diff.removed, actor, undefined, {
              skipAutoComplete: true,
            });
          }
        }
        const routing = this.audience
          ? await this.audience.routingFor(fresh, tx, [...diff.added, ...diff.removed])
          : {};
        await this.eventBus.emit(
          tx,
          CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
          { letterId: letter.id, added: diff.added, removed: diff.removed, ...routing },
          { actorId: actor.id, aggregateType: 'letter', aggregateId: letter.id },
        );
      }
    }

    if (input.confirmActor) {
      await this.applyConfirmActor(
        tx,
        letter,
        actor,
        input.confirmActor,
        formFields,
        pressCompletion,
        lastPressedUserId,
      );
    }
    if (input.deliveryMail) {
      await this.applyDeliveryMail(tx, letter, input.deliveryMail, formFields);
    }
    if (input.deliveryOther) {
      await this.applyDeliveryOther(tx, letter, input.deliveryOther, formFields);
    }
  }

  /** Фиксация подтверждения/подписания (`confirm_actor`):
   *  - в коллективном сборе (`pressCompletion`) подписать можно только за себя;
   *  - при прямом переходе канцелярии («Подписано на бумаге») требуется право
   *    `correspondence.register` и явный `actorUserId`. */
  private async applyConfirmActor(
    tx: TransactionClient,
    letter: LetterDetailRow,
    actor: WorkflowActor,
    confirm: NonNullable<TransitionFormInput['confirmActor']>,
    formFields: WorkflowFormApplied['fields'],
    pressCompletion: boolean,
    lastPressedUserId?: string,
  ): Promise<void> {
    if (confirm.method === 'esign') {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Electronic signature is not available yet',
        { field: 'confirmActor.method', reason: 'esign_unavailable' },
      );
    }
    const isRegistrar = actor.permissions.includes(Permission.CORRESPONDENCE_REGISTER);
    // При закрытии кворума снятием участника подписантом остаётся последний сдавший (`lastPressedUserId`),
    // а не сотрудник, выполнивший снятие.
    const effectiveActorId = pressCompletion && lastPressedUserId ? lastPressedUserId : actor.id;
    if (confirm.actorUserId && confirm.actorUserId !== effectiveActorId) {
      if (pressCompletion || !isRegistrar) {
        throw DomainException.forbidden('Cannot sign on behalf of another user');
      }
    }
    if (!pressCompletion && !confirm.actorUserId) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Signer user is required', {
        field: 'confirmActor.actorUserId',
        reason: 'required',
      });
    }
    let signerUserId = effectiveActorId;
    if (confirm.actorUserId) {
      const active = await this.profiles.filterActiveUserIds([confirm.actorUserId], tx);
      if (active.length === 0) {
        throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Signer user is not active', {
          field: 'confirmActor.actorUserId',
          reason: 'inactive',
        });
      }
      signerUserId = confirm.actorUserId;
    }
    // Проверяем членство подписанта в секретном проекте письма.
    if (letter.projectId) {
      await assertProjectMembersMasked(
        this.projects,
        letter.projectId,
        [signerUserId],
        tx,
        effectiveActorId ? { id: effectiveActorId, permissions: [] } : undefined,
      );
    }
    const now = new Date();
    await this.letters.update(tx, letter.id, {
      signedById: signerUserId,
      signedAt: now,
      signMethod: 'paper',
    });
    formFields.signedById = { from: letter.signedById, to: signerUserId };
    formFields.signMethod = { from: letter.signMethod, to: 'paper' };
  }

  /** Подготовка отправки по электронной почте (`delivery_mail`). */
  private async applyDeliveryMail(
    tx: TransactionClient,
    letter: LetterDetailRow,
    mail: NonNullable<TransitionFormInput['deliveryMail']>,
    formFields: WorkflowFormApplied['fields'],
  ): Promise<void> {
    if (letter.registeredAt === null || !letter.regNumber) {
      throw new DomainException(
        ErrorCode.LETTER_NOT_EDITABLE,
        'Unregistered letter cannot be sent',
      );
    }
    if (!(await this.outgoingMail.canSend())) {
      throw new DomainException(
        ErrorCode.LETTER_MAIL_NOT_CONFIGURED,
        'Outgoing mail is not configured',
      );
    }
    const attachments = await this.letters.attachments(letter.id, tx);
    if (letter.signMethod === 'paper' && !attachments.some((a) => a.role === 'signed_scan')) {
      throw new DomainException(
        ErrorCode.LETTER_SIGNED_SCAN_REQUIRED,
        'Signed scan attachment is required for paper-signed outgoing letter',
      );
    }
    const attachmentsById = new Map(attachments.map((a) => [a.id, a]));
    const selectedFileIds: string[] = [];
    for (const attachmentId of mail.attachmentIds) {
      const found = attachmentsById.get(attachmentId);
      if (!found) {
        throw new DomainException(
          ErrorCode.VALIDATION_FAILED,
          'Attachment does not belong to letter',
          { field: 'deliveryMail.attachmentIds', attachmentId },
        );
      }
      selectedFileIds.push(found.fileId);
    }
    if (selectedFileIds.length > 0) {
      const refs = await this.files.refs(selectedFileIds, tx);
      const totalBytes = refs.reduce((acc, file) => acc + file.size, 0);
      if (totalBytes > MAX_EMAIL_ATTACHMENTS_BYTES) {
        throw new DomainException(
          ErrorCode.VALIDATION_FAILED,
          'Total email attachment size exceeds 50 MB',
          { field: 'deliveryMail.attachmentIds', maxBytes: MAX_EMAIL_ATTACHMENTS_BYTES },
        );
      }
    }
    const emailsPayload = { to: mail.to, cc: mail.cc ?? [] };
    await this.letters.update(tx, letter.id, {
      sentToEmails: emailsPayload as Prisma.InputJsonValue,
      sendError: null,
    });
    formFields.sentToEmails = { from: letter.sentToEmails, to: emailsPayload };
  }

  /** Фиксация отправки иным способом (`delivery_other`). */
  private async applyDeliveryOther(
    tx: TransactionClient,
    letter: LetterDetailRow,
    other: NonNullable<TransitionFormInput['deliveryOther']>,
    formFields: WorkflowFormApplied['fields'],
  ): Promise<void> {
    if (letter.registeredAt === null || !letter.regNumber) {
      throw new DomainException(
        ErrorCode.LETTER_NOT_EDITABLE,
        'Unregistered letter cannot be sent',
      );
    }
    const dictionaryId = await this.dictionaries.dictionaryIdByCode(
      DELIVERY_METHOD_DICTIONARY_CODE,
      tx,
    );
    const method = dictionaryId
      ? await this.dictionaries.activeItemRef(dictionaryId, other.sendMethodId, tx)
      : null;
    if (!method) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Delivery method not found', {
        field: 'deliveryOther.sendMethodId',
        reason: 'not_found',
      });
    }
    const sentAt = new Date(other.sentAt);
    await this.letters.update(tx, letter.id, {
      sendMethodId: other.sendMethodId,
      sentAt,
      sendNote: other.note ?? null,
      sendError: null,
    });
    formFields.sendMethodId = { from: letter.sendMethodId, to: other.sendMethodId };
    formFields.sentAt = { from: letter.sentAt?.toISOString() ?? null, to: sentAt.toISOString() };
  }
}
