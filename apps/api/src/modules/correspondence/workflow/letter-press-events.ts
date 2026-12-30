import { Inject, Injectable, Optional } from '@nestjs/common';
import { CORRESPONDENCE_EVENTS, type PressConfig, type PressEntryResult } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../../core/ports/role-membership.port.js';
import type {
  PressHostEvents,
  PressRecord,
  PressRoundRef,
} from '../../../core/ports/workflow-press-host.port.js';
import {
  PROJECT_CHAT_READER,
  PROJECT_READER,
  type ProjectChatReader,
  type ProjectReader,
} from '../../projects/ports/project-reader.port.js';
import { secretProjectAllowedUsers } from '../access/letter-secret-project-access.js';
import type { LetterDetailRow } from '../letters/letter-row.js';
import { LettersRepository } from '../letters/letters.repository.js';

/**
 * События сбора отметок категории `letter` (#463): прогресс карточки, блоки
 * чата и адресные уведомления. Вынесено из хоста (I5): хост держит
 * блокировки, права и источники, а адресация и анти-спам живут здесь —
 * зеркало `tasks/press/task-press-events.ts`.
 *
 * «Все сотрудники» — broadcast-раунд: персональные уведомления о старте не
 * рассылаются (запрос виден в карточке); возврат остаётся адресным.
 */
@Injectable()
export class LetterPressEvents implements PressHostEvents {
  constructor(
    private readonly letters: LettersRepository,
    private readonly eventBus: EventBus,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
    @Optional() @Inject(PROJECT_CHAT_READER) private readonly projectChat?: ProjectChatReader,
    @Optional() @Inject(ROLE_MEMBERSHIP_READER) private readonly membership?: RoleMembershipReader,
  ) {}

  /** Прогресс в карточке перечитать (payload письма): круг письма +
   *  участники адресного раунда (могут быть вне ролей). */
  async updated(
    tx: TransactionClient,
    record: PressRecord,
    actorId: string,
    round: PressRoundRef,
    config: Pick<PressConfig, 'sources'>,
  ): Promise<void> {
    const letter = await this.letterOf(record.id, tx);
    const broadcast = config.sources.some((source) => source.kind === 'all_employees');
    const audience = await this.filterSecretProjectAudience(
      letter,
      [
        ...(await this.audienceOf(letter, tx)),
        ...(broadcast ? [] : round.entries.map((entry) => entry.userId)),
      ],
      tx,
    );
    await this.eventBus.emit(
      tx,
      CORRESPONDENCE_EVENTS.LETTER_PRESS_UPDATED,
      {
        letterId: letter.id,
        regNumber: letter.regNumber,
        audience,
        fields: ['press'],
      },
      { actorId, aggregateType: 'letter', aggregateId: letter.id },
    );
  }

  /** Сдача отметки в чат малых раундов: «Иванов ознакомлен». */
  async submitted(
    tx: TransactionClient,
    record: PressRecord,
    actorId: string,
    transitionName: string,
    result: PressEntryResult,
    pressed: number,
    total: number,
  ): Promise<void> {
    const letter = await this.letterOf(record.id, tx);
    const audience = await this.filterSecretProjectAudience(
      letter,
      await this.audienceOf(letter, tx),
      tx,
    );
    await this.eventBus.emit(
      tx,
      CORRESPONDENCE_EVENTS.LETTER_PRESS_SUBMITTED,
      {
        letterId: letter.id,
        regNumber: letter.regNumber,
        subject: letter.subject,
        audience,
        transitionName,
        broadcast: false,
        result: {
          text: result.text.slice(0, 500),
          fileCount: result.fileCount,
          minutes: result.minutes,
        },
        pressed,
        total,
      },
      { actorId, aggregateType: 'letter', aggregateId: letter.id },
    );
  }

  /** Возврат на доработку: личное уведомление каждому (действие адресное
   *  даже в broadcast). */
  async returned(
    tx: TransactionClient,
    record: PressRecord,
    actorId: string,
    round: PressRoundRef & { transitionName: string },
    userIds: string[],
    reason: string,
    broadcast: boolean,
  ): Promise<void> {
    const letter = await this.letterOf(record.id, tx);
    const audience = await this.filterSecretProjectAudience(
      letter,
      [
        ...(await this.audienceOf(letter, tx)),
        ...(broadcast ? userIds : round.entries.map((entry) => entry.userId)),
      ],
      tx,
    );
    await this.eventBus.emit(
      tx,
      CORRESPONDENCE_EVENTS.LETTER_PRESS_RETURNED,
      {
        letterId: letter.id,
        regNumber: letter.regNumber,
        subject: letter.subject,
        audience,
        transitionName: round.transitionName,
        broadcast,
        userIds,
        reason,
      },
      { actorId, aggregateType: 'letter', aggregateId: letter.id },
    );
  }

  /** Кворум собран, но проверки кнопки не прошли (#463, В1): отметка
   *  последнего сохранена, расписавшему — причины и просьба нажать самому.
   *  Повторного сбора нет: раунд уже закрыт. */
  async completionBlocked(
    tx: TransactionClient,
    record: PressRecord,
    actorId: string | null,
    round: { transitionName: string },
    reasons: string[],
  ): Promise<void> {
    const letter = await this.letterOf(record.id, tx);
    const rawTargets = [
      letter.resolverId ??
        letter.addresseeId ??
        (letter.direction === 'outgoing' ? letter.createdBy : null),
    ].filter((id): id is string => Boolean(id));
    const audience = await this.filterSecretProjectAudience(letter, rawTargets, tx);
    await this.eventBus.emit(
      tx,
      CORRESPONDENCE_EVENTS.LETTER_PRESS_COMPLETION_BLOCKED,
      {
        letterId: letter.id,
        regNumber: letter.regNumber,
        subject: letter.subject,
        // Ответственный за кнопку письма — расписавший, адресат или автор исходящего (BIZ-07, #2038).
        audience,
        transitionName: round.transitionName,
        reasons: reasons.slice(0, 20),
      },
      { actorId, aggregateType: 'letter', aggregateId: letter.id },
    );
  }

  /** Старт адресного раунда: участникам «Нужно сдать». Для источника
   *  «Все сотрудники» событие не эмитится (анти-спам) — решает движок. */
  async started(
    tx: TransactionClient,
    record: PressRecord,
    payload: {
      transitionName: string;
      participantIds: string[];
      broadcast: boolean;
      actorId: string | null;
    },
  ): Promise<void> {
    const letter = await this.letterOf(record.id, tx);
    const audience = await this.filterSecretProjectAudience(
      letter,
      [...(await this.audienceOf(letter, tx)), ...payload.participantIds],
      tx,
    );
    await this.eventBus.emit(
      tx,
      CORRESPONDENCE_EVENTS.LETTER_PRESS_STARTED,
      {
        letterId: letter.id,
        regNumber: letter.regNumber,
        subject: letter.subject,
        audience,
        transitionName: payload.transitionName,
        broadcast: payload.broadcast,
        participantIds: payload.participantIds,
      },
      { actorId: payload.actorId, aggregateType: 'letter', aggregateId: letter.id },
    );
  }

  /** Отсекает исключённых из закрытого проекта получателей WS/уведомлений (#2038). */
  private async filterSecretProjectAudience(
    letter: LetterDetailRow,
    userIds: readonly string[],
    tx: TransactionClient,
  ): Promise<string[]> {
    const unique = [...new Set(userIds)];
    if (unique.length === 0) return [];
    const allowed = await secretProjectAllowedUsers(
      letter.projectId,
      this.projects,
      this.projectChat,
      this.membership,
      tx,
    );
    return allowed === null ? unique : unique.filter((id) => allowed.has(id));
  }

  private async letterOf(letterId: string, tx: TransactionClient): Promise<LetterDetailRow> {
    const letter = await this.letters.findDetailById(letterId, tx);
    if (!letter) throw new Error(`Letter ${letterId} not found for press event`);
    return letter;
  }

  /** Круг письма (#461, #464): регистратор, адресат, исполнитель письма,
   *  расписавший, автор исходящего (для входящего создатель в круг
   *  конфиденциального не входит — security #463) и все строки участников. */
  private async audienceOf(letter: LetterDetailRow, tx: TransactionClient): Promise<string[]> {
    const participants = await this.letters.participants(letter.id, tx);
    return [
      ...new Set([
        ...(letter.registrarId ? [letter.registrarId] : []),
        ...(letter.addresseeId ? [letter.addresseeId] : []),
        ...(letter.executorId ? [letter.executorId] : []),
        ...(letter.resolverId ? [letter.resolverId] : []),
        ...(letter.direction === 'outgoing' ? [letter.createdBy] : []),
        ...(letter.signedById ? [letter.signedById] : []),
        ...participants.map((participant) => participant.userId),
      ]),
    ];
  }
}
