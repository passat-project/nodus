import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CORRESPONDENCE_EVENTS,
  ErrorCode,
  type AuthUser,
  type LetterDetail,
  type UpdateLetterBody,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FILE_STORAGE, type FileStorage } from '../../../core/ports/file-storage.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { companyDate } from '../../../core/time/company-time.js';
import {
  canInviteLetterParticipants,
  canRegisterLetters,
  canViewLetter,
  letterAccessOf,
} from '../access/letter-access.js';
import { LetterAudienceService } from '../events/letter-audience.service.js';
import { WORKFLOW_PRESS, type WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import {
  LetterAttachedRefsRepository,
  type LetterAttachedRefInput,
} from './letter-attached-refs.repository.js';
import { LetterAttachedRefsValidator, sameAttachedRefs } from './letter-attached-refs.validator.js';
import { LetterFieldsValidator } from './letter-fields.validator.js';
import { LetterFieldsWriter } from './letter-fields.writer.js';
import { LetterFormulaService } from './letter-formula.service.js';
import {
  canEditLetterRow,
  hasIncomingOnlyFields,
  registrationValuesOf,
} from './letter-query-where.js';
import {
  assertLetterUpdateGuards,
  emitLetterParticipantsAdded,
  syncOutgoingRoundParticipants,
} from './letter-mutation.helpers.js';
import { LettersQueryService } from './letters-query.service.js';
import { LettersRepository } from './letters.repository.js';

/**
 * Мутации писем (#55): правка реквизитов (В3; редизайн #56 — и
 * незарегистрированного по месту в карточке; #461 — флаг конфиденциальности
 * и строки приложенных), удаление спама (Р12), присоединение к обсуждению
 * (Р10), приглашение коллеги и личный признак «просмотрено» (редизайн #56).
 */
@Injectable()
export class LettersMutationService {
  constructor(
    private readonly repo: LettersRepository,
    private readonly query: LettersQueryService,
    private readonly validator: LetterFieldsValidator,
    private readonly fields: LetterFieldsWriter,
    private readonly letterFormulas: LetterFormulaService,
    private readonly attached: LetterAttachedRefsRepository,
    private readonly attachedValidator: LetterAttachedRefsValidator,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Optional() private readonly audience?: LetterAudienceService,
    @Optional() @Inject(WORKFLOW_PRESS) private readonly press?: WorkflowPress,
  ) {}

  /** `PATCH /letters/:id` — правка реквизитов письма канцелярией или автором черновика. */
  async update(user: AuthUser, id: string, body: UpdateLetterBody): Promise<LetterDetail> {
    const row = await this.query.visibleRow(user, id);
    const initialParticipants = await this.repo.participants(id);
    if (!canEditLetterRow(user, row, initialParticipants)) {
      throw new DomainException(ErrorCode.LETTER_NOT_EDITABLE, 'Letter is not editable');
    }
    if (body.addresseeId !== undefined && row.registeredAt !== null) {
      throw new DomainException(ErrorCode.LETTER_NOT_EDITABLE, 'Addressee is not editable');
    }
    if (!canRegisterLetters(user) && hasIncomingOnlyFields(body)) {
      throw new DomainException(ErrorCode.LETTER_NOT_EDITABLE, 'Letter fields are not editable');
    }
    const today = companyDate(new Date());
    await this.txRunner.run(async (tx) => {
      await this.repo.lock(tx, id);
      const fresh = await this.repo.findDetailById(id, tx);
      if (!fresh || fresh.deletedAt !== null) throw DomainException.notFound('Letter not found');
      const freshParticipants = await this.repo.participants(id, tx);
      // Повторная проверка видимости под FOR UPDATE (защита от TOCTOU, ADR-0050, #1275):
      // пока запрос ждал замок, другой регистратор мог зарегистрировать письмо как
      // конфиденциальное — посторонний регистратор обязан получить 404, а не снять гриф.
      const freshParticipantIds = fresh.confidential
        ? new Set(freshParticipants.map((participant) => participant.userId))
        : undefined;
      if (!canViewLetter(user, fresh, freshParticipantIds)) {
        throw DomainException.notFound('Letter not found');
      }
      if (!canEditLetterRow(user, fresh, freshParticipants)) {
        throw new DomainException(ErrorCode.LETTER_NOT_EDITABLE, 'Letter is not editable');
      }
      if (body.addresseeId !== undefined && fresh.registeredAt !== null) {
        throw new DomainException(ErrorCode.LETTER_NOT_EDITABLE, 'Addressee is not editable');
      }
      const { data, changes } = await this.validator.patch(
        registrationValuesOf(fresh),
        (fresh.customFields ?? {}) as Record<string, unknown>,
        body,
        fresh.typeId,
        today,
        user,
      );
      await assertLetterUpdateGuards(
        { validator: this.validator, fields: this.fields },
        tx,
        id,
        fresh,
        data,
        body.customFields,
      );
      // «Приложенные письма» (#461, Р3): правка набором; история — счётчиком
      // строк, только если набор реально изменился.
      let attachedRows: LetterAttachedRefInput[] | null = null;
      if (body.attachedRefs !== undefined) {
        const next = await this.attachedValidator.validate(body.attachedRefs);
        const before = await this.attached.attachedRefs(id);
        // Набор не изменился (правились другие поля, окно прислало то же) —
        // строки не пересоздаём: delete+insert менял бы id и писал лишнее.
        if (!sameAttachedRefs(before, next)) {
          attachedRows = next;
          changes.push({
            field: 'attachedRefs',
            from: String(before.length),
            to: String(next.length),
          });
        }
      }
      // «Конфиденциально» (#461, Р4): флаг в карточке; история — «Да/Нет».
      // Монотонность грифа: нельзя снять `confidential` с ответа на конфиденциальное
      // входящее письмо; снятие грифа на не-черновике доступно только канцелярии.
      const confidentialChanged =
        body.confidential !== undefined && body.confidential !== fresh.confidential;
      if (confidentialChanged) {
        if (body.confidential === false) {
          const isOutgoingDraft =
            fresh.direction === 'outgoing' &&
            fresh.systemState === 'backlog' &&
            fresh.registeredAt === null;
          if (!isOutgoingDraft && !canRegisterLetters(user)) {
            throw DomainException.forbidden('Only registrar can remove confidential flag');
          }
          if (fresh.direction === 'outgoing') {
            const replyRef = await this.repo.replyTo(id, tx);
            if (replyRef) {
              const parent = await this.repo.findDetailById(replyRef.id, tx);
              if (parent?.confidential) {
                throw DomainException.forbidden(
                  'Cannot remove confidential flag from reply to confidential letter',
                );
              }
            }
          }
        }
        changes.push({
          field: 'confidential',
          from: String(fresh.confidential),
          to: String(body.confidential),
        });
      }
      if (changes.length === 0) return;
      // Эффективный подписант: смена корреспондента могла сбросить его в null
      // (валидатор), и проекция CRM не должна оставить чужой контакт.
      const signerChange = changes.find((change) => change.field === 'signerId');
      await this.repo.update(tx, id, {
        ...data,
        ...(body.confidential === undefined ? {} : { confidential: body.confidential }),
      });
      // Синхронный пересчёт формул письма в той же tx (#632): ответ PATCH
      // несёт свежие значения — обработчик опаздывает на цикл диспетчера.
      const changedFieldIds = changes
        .filter((change) => change.field.startsWith('cf.'))
        .map((change) => change.field.slice(3));
      if (changedFieldIds.length > 0) {
        await this.letterFormulas.recalcAfterValuesChange(tx, user.id, id, changedFieldIds);
      }
      // Если изменились согласующие или подписанты исходящего (#464) —
      // зеркалим их в `letter_participants` (роль `'round'`), чтобы дать им
      // видимость черновика и доступ в чат письма без чтения JSONB в SQL.
      const updatedForRouting = {
        ...fresh,
        confidential: body.confidential ?? fresh.confidential,
        addresseeId: (data.addresseeId as string | null | undefined) ?? fresh.addresseeId,
      };
      await syncOutgoingRoundParticipants(
        { repo: this.repo, eventBus: this.eventBus, press: this.press, audience: this.audience },
        tx,
        user,
        id,
        fresh,
        updatedForRouting,
        changedFieldIds,
        (data.customFields ?? fresh.customFields ?? {}) as Record<string, unknown>,
      );
      if (attachedRows !== null) await this.attached.replace(tx, id, attachedRows);
      const routing = this.audience ? await this.audience.routingFor(updatedForRouting, tx) : {};
      const projectChanged = changes.some((change) => change.field === 'projectId');
      const needFileIds =
        body.confidential === true ||
        (confidentialChanged && body.confidential === false) ||
        projectChanged;
      const letterFileIds = needFileIds ? await this.repo.fileIds(id, tx) : undefined;
      await this.eventBus.emit(
        tx,
        CORRESPONDENCE_EVENTS.LETTER_UPDATED,
        {
          letterId: id,
          changes,
          ...(body.counterpartyId !== undefined ? { counterpartyId: body.counterpartyId } : {}),
          ...(signerChange ? { signerId: signerChange.to as string | null } : {}),
          registered: fresh.registeredAt !== null,
          // Передаём `fileIds` при смене грифа или привязки к проекту (ADR-0050, #1275, #1709).
          ...(body.confidential !== undefined ? { confidential: body.confidential } : {}),
          ...(letterFileIds !== undefined ? { fileIds: letterFileIds } : {}),
          ...routing,
        },
        { actorId: user.id, aggregateType: 'letter', aggregateId: id },
      );
    });
    return this.query.detail(user, id);
  }

  /** `DELETE /letters/:id` — спам из «Новые» (Р12 + надгробие #56, Р13):
   *  файлы и вложения сносятся физически, строка письма живёт с deleted_at и
   *  Message-ID — повторный импорт удалённого (сброс UIDVALIDITY, полный
   *  переобход) не возвращает мусор в «Новые». */
  async deleteSpam(user: AuthUser, id: string): Promise<void> {
    const assertDeletable = (item: Parameters<typeof letterAccessOf>[1]) => {
      if (!letterAccessOf(user, item, false).canDeleteSpam)
        throw new DomainException(ErrorCode.LETTER_NOT_DELETABLE, 'Letter is not deletable');
    };
    assertDeletable(await this.query.visibleRow(user, id));
    const fileIds = await this.txRunner.run(async (tx) => {
      await this.repo.lock(tx, id);
      // Перечитываем и перепроверяем право удаления под FOR UPDATE: защита от
      // гонки TOCTOU, когда соседний секретарь успел зарегистрировать письмо.
      const fresh = await this.repo.findDetailById(id, tx);
      if (!fresh || fresh.deletedAt !== null) throw DomainException.notFound('Letter not found');
      assertDeletable(fresh);
      const ids = await this.repo.fileIds(id, tx);
      // Закрываем открытый раунд сбора отметок, чтобы он не остался осиротевшим после удаления письма.
      await this.press?.cancelForRecord(tx, 'letter', id);
      await this.repo.tombstone(tx, id);
      const routing = this.audience ? await this.audience.registrarsRouting(tx) : {};
      const payload = { letterId: id, fileIds: ids, ...routing };
      const meta = { actorId: user.id, aggregateType: 'letter', aggregateId: id };
      await this.eventBus.emit(tx, CORRESPONDENCE_EVENTS.LETTER_DELETED, payload, meta);
      return ids;
    });
    // После коммита: файлы письма больше никому не нужны (best-effort).
    await this.storage.remove(fileIds).catch(() => undefined);
  }

  /** `POST /letters/:id/join` — «Присоединиться к обсуждению» (идемпотентно).
   *  Канцелярия может «начать обсуждение» и до регистрации (редизайн #56),
   *  остальным — только зарегистрированное письмо. */
  async join(user: AuthUser, id: string): Promise<LetterDetail> {
    const row = await this.query.visibleRow(user, id);
    const participants = await this.repo.participants(id);
    const isParticipant =
      participants.some((participant) => participant.userId === user.id) ||
      row.addresseeId === user.id;
    // У конфиденциального «Присоединиться» может только регистратор ЭТОГО
    // письма или держатель права (#461, Р4): прочая канцелярия письма не
    // видит, а участнику присоединяться незачем.
    if (!letterAccessOf(user, row, isParticipant).canJoin) {
      throw DomainException.notFound('Letter is not joinable');
    }
    await this.addOneParticipant(user, id, user.id);
    return this.query.detail(user, id);
  }

  /** Личное присоединение — одиночная вставка (join) с перепроверкой под FOR UPDATE. */
  private async addOneParticipant(user: AuthUser, id: string, userId: string): Promise<void> {
    await this.txRunner.run(async (tx) => {
      await this.repo.lock(tx, id);
      const fresh = await this.repo.findDetailById(id, tx);
      if (!fresh || fresh.deletedAt !== null) {
        throw DomainException.notFound('Letter not found');
      }
      const participants = await this.repo.participants(id, tx);
      const isParticipant =
        participants.some((participant) => participant.userId === user.id) ||
        fresh.addresseeId === user.id;
      // Повторная проверка под замком строки: защита от гонки с включением `confidential` или удалением.
      if (!letterAccessOf(user, fresh, isParticipant).canJoin) {
        throw DomainException.notFound('Letter is not joinable');
      }
      if (await this.repo.addParticipant(tx, id, userId)) {
        await emitLetterParticipantsAdded(
          { eventBus: this.eventBus, audience: this.audience },
          tx,
          user.id,
          id,
          fresh,
          [userId],
        );
      }
    });
  }

  /** `POST /letters/:id/participants` — пригласить коллег в обсуждение или
   *  наблюдателями (#56, #464, #440); повторные приглашения — не ошибка,
   *  просто текущий состав. Событие состава — одно на пачку. */
  async addParticipants(
    user: AuthUser,
    id: string,
    userIds: string[],
    role: 'participant' | 'observer' = 'participant',
  ): Promise<LetterDetail> {
    const row = await this.query.visibleRow(user, id);
    if (!canInviteLetterParticipants(user, row, role)) {
      throw DomainException.forbidden('Letter participant invite not allowed');
    }
    const active = await this.profiles.filterActiveUserIds(userIds);
    if (active.length !== userIds.length) {
      throw DomainException.notFound('User not found');
    }
    const added: string[] = [];
    await this.txRunner.run(async (tx) => {
      await this.repo.lock(tx, id);
      // Повторная проверка под замком (TOCTOU, #464/#440): состояние письма и
      // конфиденциальность могли измениться между чтением и блокировкой.
      const fresh = await this.repo.findDetailById(id, tx);
      if (!fresh || fresh.deletedAt !== null) {
        throw DomainException.notFound('Letter not found');
      }
      if (!canInviteLetterParticipants(user, fresh, role)) {
        throw DomainException.forbidden('Letter participant invite not allowed');
      }
      // BIZ-06.1 (решение A1): в секретный проект нельзя пригласить внешнего сотрудника.
      if (fresh.projectId) {
        await this.validator.assertSecretProjectMembers?.(fresh.projectId, userIds, tx);
      }
      for (const userId of userIds) {
        if (await this.repo.addParticipant(tx, id, userId, role)) added.push(userId);
      }
      if (added.length > 0) {
        await emitLetterParticipantsAdded(
          { eventBus: this.eventBus, audience: this.audience },
          tx,
          user.id,
          id,
          fresh,
          added,
          { role, regNumber: fresh.regNumber, subject: fresh.subject },
        );
      }
    });
    return this.query.detail(user, id);
  }

  /** `POST /letters/:id/view` — личный признак «просмотрено» (редизайн #56):
   *  не бизнес-действие — без аудита и события; идемпотентен. */
  async markViewed(user: AuthUser, id: string): Promise<void> {
    await this.query.visibleRow(user, id);
    await this.repo.markViewed(id, user.id);
  }
}
