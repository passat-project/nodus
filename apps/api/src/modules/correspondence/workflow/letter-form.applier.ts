import { Inject, Injectable, Optional } from '@nestjs/common';
import { ErrorCode, isDashOnlyMarker, sameCustomFieldValue } from '@nodus/contracts';
import type { CustomFieldValue, CustomFieldValues } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { WorkflowFormApplied } from '../../../core/ports/workflow-entity.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { canViewLetter } from '../access/letter-access.js';
import { isLetterHiddenBySecretProject } from '../access/letter-secret-project-access.js';
import { companyDate } from '../../../core/time/company-time.js';
import { LetterAttachedRefsRepository } from '../letters/letter-attached-refs.repository.js';
import { LetterAttachedRefsValidator } from '../letters/letter-attached-refs.validator.js';
import { LetterFieldsWriter } from '../letters/letter-fields.writer.js';
import type { LetterDetailRow } from '../letters/letter-row.js';
import { LetterThreadingService } from '../letters/letter-threading.service.js';
import { LettersRepository } from '../letters/letters.repository.js';
import { LetterFieldsValidator, asDate } from '../letters/letter-fields.validator.js';

const EMPTY: WorkflowFormApplied = { fields: {}, timeEntryId: null, result: null };

const isoOf = (value: Date | null): string | null =>
  value ? value.toISOString().slice(0, 10) : null;

/** 422 подтверждения связи «ответ на» (#56, Р5). */
const relationFail = (reason: 'not_found' | 'not_outgoing_registered' | 'suggestion_mismatch') =>
  new DomainException(ErrorCode.LETTER_RELATION_INVALID, 'Letter relation is invalid', {
    field: 'replyToLetterId',
    reason,
  });

/** Ключи атрибутов, которые окно РЕАЛЬНО изменило (Р5 #632): умолчания
 *  формы и повтор того же значения формулу не снимают. Сравниваем ввод окна
 *  с текущими значениями — не итог валидатора (там уже подмешаны умолчания). */
function changedCustomFieldKeys(before: CustomFieldValues | undefined, input: unknown): string[] {
  const requested = (input as { customFields?: Record<string, unknown> } | null | undefined)
    ?.customFields;
  if (!requested || typeof requested !== 'object') return [];
  const base = before ?? {};
  return Object.keys(requested).filter((key) => !sameCustomFieldValue(base[key], requested[key]));
}

/**
 * Собирает патч атрибутов окна регистрации для `applyFormulaValues`:
 * формульно-заблокированные ключи исключаются, а ранее заполненные поля,
 * очищенные маркером-дефисом (`—`) и отброшенные `prepareCreate`, передаются
 * как `null`, чтобы `prepareUpdate` удалил ключ и эмитил `{ from, to: null }`.
 */
function buildCustomFieldsPatch(
  current: CustomFieldValues,
  registrationInput: unknown,
  prepared: Record<string, unknown>,
  locked: ReadonlySet<string>,
): Record<string, CustomFieldValue | null> {
  const patch: Record<string, CustomFieldValue | null> = {};
  for (const [fieldId, value] of Object.entries(prepared)) {
    if (!locked.has(fieldId)) patch[fieldId] = value as CustomFieldValue | null;
  }
  const requested = (
    registrationInput as { customFields?: Record<string, unknown> } | null | undefined
  )?.customFields;
  if (requested && typeof requested === 'object') {
    for (const [fieldId, raw] of Object.entries(requested)) {
      if (
        Object.hasOwn(current, fieldId) &&
        isDashOnlyMarker(raw) &&
        !locked.has(fieldId) &&
        !Object.hasOwn(prepared, fieldId)
      ) {
        patch[fieldId] = null;
      }
    }
  }
  return patch;
}

/**
 * Применение окна «Регистрация» (#55, Р1; #56 — связь «ответ на»): проверка
 * тех же полей, что у формы, и запись реквизитов в письмо. Номер письма здесь
 * НЕ ставится — его выдаёт движок пост-действием `assign_number` и передаёт
 * адаптеру в `meta.numbering` (транзакция одна). Подтверждённая подсказка
 * «ответ на» — только свежая цель-исходящее (произвольные связи — #461),
 * вставка идемпотентна (частичный unique «один reply_to»).
 */
@Injectable()
export class LetterFormApplier {
  constructor(
    private readonly letters: LettersRepository,
    private readonly validator: LetterFieldsValidator,
    private readonly fields: LetterFieldsWriter,
    private readonly threading: LetterThreadingService,
    private readonly attached: LetterAttachedRefsRepository,
    private readonly attachedValidator: LetterAttachedRefsValidator,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  async apply(
    tx: TransactionClient,
    letter: LetterDetailRow,
    actor: { id: string; permissions: readonly string[] },
    input: { registration?: unknown },
  ): Promise<WorkflowFormApplied> {
    if (!input.registration) return EMPTY;
    const today = companyDate(new Date());
    const currentCustomFields = (letter.customFields ?? {}) as CustomFieldValues;
    const { values, extra, customFields } = await this.validator.registration(
      letter.typeId,
      input.registration,
      actor,
      today,
      // Значения, поставленные PATCH до регистрации, — база: окно их
      // перекрывает, умолчания заполняют только пустое (#646).
      currentCustomFields,
    );
    // При привязке письма к секретному проекту проверяем полный круг существующих участников и ролей.
    if (values.projectId && this.validator.assertSecretProjectMembers) {
      const existingParticipants = await this.letters.participants(letter.id, tx);
      await this.validator.assertSecretProjectMembers(
        values.projectId,
        [
          values.addresseeId,
          letter.executorId,
          letter.resolverId,
          letter.signedById,
          letter.direction === 'outgoing' ? letter.createdBy : null,
          ...existingParticipants.map((participant) => participant.userId),
        ],
        tx,
        actor,
      );
    }
    // Формульно-заблокированные атрибуты окно не пишет (решение владельца
    // по #660): значение в формульной ячейке даёт только формула — своя или
    // привязки места. Регистрация не блокируется, поле просто пропускается;
    // умолчания формы и повтор того же значения — не «вписано руками»,
    // поэтому сравниваем ввод окна с текущими значениями.
    const changedKeys = changedCustomFieldKeys(currentCustomFields, input.registration);
    const locked =
      changedKeys.length > 0
        ? await this.fields.lockedFieldIds(tx, letter.id, changedKeys)
        : new Set<string>();
    const customPatch = buildCustomFieldsPatch(
      currentCustomFields,
      input.registration,
      customFields,
      locked,
    );
    // «Основной документ письма» (#56): у письма с файлами-кандидатами один
    // обязан быть выбран звездой — номер присваивается конкретному документу
    // (главный де-факто: main или PDF-копия тела).
    const attachments = await this.letters.attachments(letter.id, tx);
    const candidates = attachments.filter(
      (a) => !a.inline && a.role !== 'source' && a.role !== 'body',
    );
    const hasMain = attachments.some((a) => a.role === 'main' || a.role === 'body_pdf');
    if (candidates.length > 0 && !hasMain) {
      throw new DomainException(
        ErrorCode.LETTER_REGISTRATION_INVALID,
        'Main document is required',
        {
          field: 'mainDocument',
          reason: 'required',
        },
      );
    }
    const fields: WorkflowFormApplied['fields'] = {};
    const diff = (field: string, from: unknown, to: unknown): void => {
      if (String(from ?? '') === String(to ?? '')) return;
      fields[field] = { from, to };
    };
    diff('counterpartyId', letter.counterpartyId, values.counterpartyId);
    diff('signerId', letter.signerId, values.signerId);
    diff('theirNumber', letter.theirNumber, values.theirNumber);
    diff('theirDate', isoOf(letter.theirDate), values.theirDate);
    diff('subject', letter.subject, values.subject);
    diff('receiptMethodId', letter.receiptMethodId, values.receiptMethodId);
    diff('projectId', letter.projectId, values.projectId);
    diff('addresseeId', letter.addresseeId, values.addresseeId);
    // Монотонность грифа (#377 audit; #2038): нельзя снять `confidential: false`
    // для ответа на конфиденциальное письмо или письма в закрытом проекте;
    // при привязке к закрытому проекту гриф включается автоматически.
    const inSecretProject =
      values.projectId && typeof this.validator.isSecretProject === 'function'
        ? await this.validator.isSecretProject(values.projectId, tx)
        : false;
    if (inSecretProject && extra.confidential === false) {
      throw DomainException.forbidden(
        'Cannot remove confidential flag from letter in secret project',
      );
    }
    if (extra.confidential === false && letter.direction === 'outgoing') {
      const existingReply = await this.letters.replyTo(letter.id, tx);
      if (existingReply) {
        const parent = await this.letters.findDetailById(existingReply.id, tx);
        if (parent?.confidential) {
          throw DomainException.forbidden(
            'Cannot remove confidential flag from reply to confidential letter',
          );
        }
      }
    }
    const nextConfidential = inSecretProject ? true : extra.confidential;
    // Флаг «Конфиденциально» из окна регистрации (#461): дифф нужен движку —
    // по нему адаптер эмитит letter_updated, и files снимает кэш текста.
    if (nextConfidential !== null) {
      diff('confidential', letter.confidential, nextConfidential);
    }
    diff('responseDeadline', isoOf(letter.responseDeadline), values.responseDeadline);

    // «Приложенные письма» и флаг (#461): строки валидируются и пишутся
    // набором в этой же транзакции; не переданное поле не трогает карточку.
    const attachedRows =
      extra.attachedRefs === null
        ? null
        : await this.attachedValidator.validate(extra.attachedRefs);
    await this.letters.update(tx, letter.id, {
      counterpartyId: values.counterpartyId,
      signerId: values.signerId,
      theirNumber: values.theirNumber,
      theirDate: asDate(values.theirDate),
      subject: values.subject,
      receiptMethodId: values.receiptMethodId,
      projectId: values.projectId,
      addresseeId: values.addresseeId,
      responseDeadline: asDate(values.responseDeadline),
      ...(nextConfidential === null ? {} : { confidential: nextConfidential }),
    });
    if (attachedRows !== null) await this.attached.replace(tx, letter.id, attachedRows);

    if (values.replyToLetterId) {
      const targetConfidential = await this.confirmReplyTo(
        tx,
        letter,
        values.replyToLetterId,
        today,
        actor,
      );
      if (targetConfidential && letter.direction === 'outgoing') {
        if (extra.confidential === false) {
          throw DomainException.forbidden(
            'Cannot remove confidential flag from reply to confidential letter',
          );
        }
        const effectiveConfidential = extra.confidential ?? letter.confidential;
        if (!effectiveConfidential) {
          await this.letters.update(tx, letter.id, { confidential: true });
          diff('confidential', letter.confidential, true);
        }
      }
    }
    // Атрибуты окна регистрации пишем ПОСЛЕ `attached.replace` и `confirmReplyTo`
    // тем же писателем, что PATCH/формулы (#1108): `fresh` внутри писателя видит
    // финальный `confidential: true` при расчёте realtime-аудитории `routingFor`,
    // а при отказе `confirmReplyTo` не тратится лишний lock/emit.
    const customChanges = await this.fields.applyFormulaValues(tx, {
      letterId: letter.id,
      values: customPatch,
      actorId: actor.id,
    });
    for (const change of customChanges) {
      fields[`cf.${change.fieldId}`] = { from: change.from, to: change.to };
    }
    return { fields, timeEntryId: null, result: null };
  }

  private async visibleToActor(
    actor: { id: string; permissions: readonly string[] },
    letterId: string,
    tx?: TransactionClient,
  ): Promise<boolean> {
    const row = await this.letters.findDetailById(letterId, tx);
    if (
      !row ||
      row.deletedAt !== null ||
      (await isLetterHiddenBySecretProject(actor, row.projectId, this.projects, tx))
    ) {
      return false;
    }
    const needMembers =
      row.confidential || (row.direction === 'outgoing' && row.registeredAt === null);
    const members = needMembers
      ? new Set(
          (await this.letters.participants(letterId, tx)).map((participant) => participant.userId),
        )
      : undefined;
    return canViewLetter(actor, row, members);
  }

  /** Галочка Вики подтверждает подсказку — цель обязана быть свежей
   *  подсказкой сервера (зарегистрированное исходящее по теме). */
  private async confirmReplyTo(
    tx: TransactionClient,
    letter: LetterDetailRow,
    replyToLetterId: string,
    today: string,
    actor: { id: string; permissions: readonly string[] },
  ): Promise<boolean> {
    const target = await this.letters.replyTargetById(tx, replyToLetterId);
    if (
      !target ||
      (await isLetterHiddenBySecretProject(actor, target.projectId, this.projects, tx))
    ) {
      throw relationFail('not_found');
    }
    // Конфиденциальное или незарегистрированное исходящее вне участия
    // регистратора не связывается и не подтверждается (#461 Р4, #464).
    const needMembers =
      target.confidential || (target.direction === 'outgoing' && target.registeredAt === null);
    const members = needMembers
      ? new Set(
          (await this.letters.participants(replyToLetterId, tx)).map(
            (participant) => participant.userId,
          ),
        )
      : undefined;
    if (!canViewLetter(actor, target, members)) throw relationFail('not_found');
    if (target.direction !== 'outgoing' || target.registeredAt === null) {
      throw relationFail('not_outgoing_registered');
    }
    const existing = await this.letters.hasReplyTo(tx, letter.id);
    const raw = await this.threading.suggestionBySubject(letter.subject, today);
    // Невидимая регистратору подсказка (конфиденциальное исходящее вне
    // участия) считается ОТСУТСТВУЮЩЕЙ: ответы «подсказки нет» и «подсказка
    // невидима» обязаны совпадать — иначе 1-битный оракул существования
    // конфиденциального исходящего (#461, Р4).
    const suggestion = raw && (await this.visibleToActor(actor, raw.id, tx)) ? raw : null;
    if (existing || suggestion?.id !== replyToLetterId) {
      throw relationFail('suggestion_mismatch');
    }
    await this.letters.linkReplyTo(tx, letter.id, replyToLetterId, 'manual');
    return target.confidential;
  }
}
