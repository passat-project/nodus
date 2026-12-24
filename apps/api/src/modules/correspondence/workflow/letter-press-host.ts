import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  customFieldIdOfKey,
  ErrorCode,
  Permission,
  ui,
  type AuthUser,
  type PressSource,
  type TransitionFormInput,
  type WorkflowActorRole,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../../core/ports/role-membership.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import type {
  PressHostEvents,
  PressHostReasons,
  PressRecord,
  PressSubmitEffects,
  WorkflowPressHost,
} from '../../../core/ports/workflow-press-host.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import {
  canRegisterLetters,
  canViewLetter,
  hasConfidentialRegistrarAccess,
} from '../access/letter-access.js';
import type { LetterDetailRow } from '../letters/letter-row.js';
import { LettersRepository } from '../letters/letters.repository.js';
import { LetterPressEvents } from './letter-press-events.js';
import { LetterPressHostRepository } from './letter-press-host.repository.js';
import { letterRolePeople } from './letter-role-people.js';

/**
 * Хост сбора отметок категории `letter` (#463): всё письменное, что нужно
 * циклу движка «Процессов», — блокировка строки письма, право управлять
 * сбором (расписавший или канцелярия), люди источников (роли письма,
 * атрибут «Сотрудник(и)»), видимость письма (регистрация и
 * конфиденциальность) и события `correspondence.letter_press_*`
 * (`LetterPressEvents`). Регистрируется DiscoveryService по `pressCategory` —
 * зеркало `TaskPressHost`.
 *
 * Личных эффектов сдачи у письма нет (нет времени и итога карточки): отметка
 * участника живёт в `press_entries`, поэтому `submitEffects`/`withdrawEffects`
 * не реализуются.
 */
@Injectable()
export class LetterPressHost implements WorkflowPressHost {
  static readonly pressCategory = 'letter';
  readonly category = LetterPressHost.pressCategory;
  readonly events: PressHostEvents;
  readonly reasons: PressHostReasons = {
    excluded: ui.letters.press.excludedReason,
    returned: ui.letters.press.returnedReason,
    deactivated: ui.letters.press.deactivatedReason,
    quorumAfterRemoval: ui.letters.press.quorumAfterRemovalReason,
    gateLabels: ui.letters.press.gateLabels,
  };

  private readonly logger = new Logger(LetterPressHost.name);

  constructor(
    private readonly letters: LettersRepository,
    private readonly hostRepo: LetterPressHostRepository,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields: CustomFieldRegistry,
    @Inject(USER_PROFILE_READER) private readonly users: UserProfileReader,
    @Inject(ROLE_MEMBERSHIP_READER) private readonly membership: RoleMembershipReader,
    events: LetterPressEvents,
  ) {
    this.events = events;
  }

  /** Канонический порядок блокировок категории — строка письма (проект у
   *  письма не блокируется: резолюция и правка карточки лок держат только
   *  на письме). */
  async lockForPress(tx: TransactionClient, recordId: string): Promise<PressRecord> {
    await this.letters.lock(tx, recordId);
    const letter = await this.letters.findDetailById(recordId, tx);
    if (!letter || letter.deletedAt !== null) {
      throw DomainException.notFound('Letter not found');
    }
    return recordOf(letter);
  }

  async record(tx: TransactionClient, recordId: string): Promise<PressRecord | null> {
    const letter = await this.letters.findDetailById(recordId, tx);
    return letter && letter.deletedAt === null ? recordOf(letter) : null;
  }

  /** Управлять сбором может расписавший (входящее), автор (исходящее, #464)
   *  или держатель права регистрации — строго при видимости письма и без мягкого удаления. */
  async canManage(tx: TransactionClient, record: PressRecord, user: AuthUser): Promise<boolean> {
    const letter = await this.letters.findDetailById(record.id, tx);
    if (!letter || letter.deletedAt !== null) return false;
    const needMembers = letter.confidential || letter.direction === 'outgoing';
    const participants = needMembers
      ? new Set((await this.letters.participants(record.id, tx)).map((p) => p.userId))
      : undefined;
    if (!canViewLetter(user, letter, participants)) return false;
    if (canRegisterLetters(user) && hasConfidentialRegistrarAccess(user, letter)) return true;
    return (
      letter.resolverId === user.id ||
      (letter.direction === 'outgoing' && letter.createdBy === user.id)
    );
  }

  /** Люди источника категории; null — источник общий (движок решает сам).
   *  У письма нет соисполнителей: эти источники проверка публикации не
   *  пропускает, хост отдаёт пусто как страховку. */
  async sourcePeople(
    tx: TransactionClient,
    record: PressRecord,
    source: PressSource,
  ): Promise<string[] | null> {
    const letter = await this.letters.findDetailById(record.id, tx);
    if (!letter || letter.deletedAt !== null) return [];
    switch (source.kind) {
      case 'role': {
        const participants = await this.letters.participants(record.id, tx);
        return letterRolePeople(letter, participants, source.roles as readonly WorkflowActorRole[]);
      }
      case 'field':
        return this.fieldIds(tx, letter, source.field);
      case 'coexecutors':
      case 'assignee_and_coexecutors':
        return [];
      // «Сотрудники» и «Все сотрудники» — общие источники движка: порядок
      // списка и штат он разворачивает сам (профили — core-порт).
      case 'employees':
      case 'all_employees':
        return null;
    }
  }

  /** Видимость категории (#461, security): в раунд попадает только тот, кто
   *  реально видит письмо — полной `canViewLetter` с ЕГО правами, а не с
   *  пустым набором. Иначе push «Нужно сдать» раскрывает существование
   *  письма и создаёт вечный кворум из тех, кто карточку открыть не может.
   *  Незарегистрированное письмо видят только держатели
   *  `correspondence.register` («Новые» — рабочее место канцелярии), у
   *  конфиденциального право `correspondence.view_confidential` расширяет
   *  круг. Права читаются портом ролей пачкой (держатели права — одним
   *  запросом): N+1 на раунде «Все сотрудники» недопустим. */
  async visibleOnly(
    tx: TransactionClient,
    record: PressRecord,
    userIds: string[],
  ): Promise<string[]> {
    if (userIds.length === 0) return userIds;
    const letter = await this.letters.findDetailById(record.id, tx);
    // Строгий fail-closed: если письмо отсутствует или удалено, никто не попадает в раунд.
    if (!letter || letter.deletedAt !== null) return [];
    // Право, которое решает видимость этого письма: до регистрации — канцелярия
    // (для исходящего также видят автор и участники `participants`, #464; для
    // конфиденциального незарегистрированного исходящего нужны оба права), у
    // зарегистрированного конфиденциального — «видеть конфиденциальные».
    // У зарегистрированного обычного письма ограничения нет: права не читаем.
    const checkRegister = letter.registeredAt === null;
    const checkConfidential = letter.confidential;
    if (!checkRegister && !checkConfidential) return userIds;
    const registerHolders = checkRegister
      ? new Set(
          (await this.membership.holdersOf(Permission.CORRESPONDENCE_REGISTER, tx)).map(
            (holder) => holder.id,
          ),
        )
      : null;
    const confidentialHolders = checkConfidential
      ? new Set(
          (await this.membership.holdersOf(Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL, tx)).map(
            (holder) => holder.id,
          ),
        )
      : null;
    // Круг участников нужен для конфиденциального и для незарегистрированного
    // исходящего (#464: согласующие/подписанты видят черновик через `round`).
    const needParticipants =
      checkConfidential || (letter.direction === 'outgoing' && letter.registeredAt === null);
    const participants = needParticipants
      ? new Set(
          (await this.letters.participants(record.id, tx)).map((participant) => participant.userId),
        )
      : undefined;
    const allowed = userIds.filter((userId) => {
      const permissions: string[] = [];
      if (registerHolders?.has(userId)) permissions.push(Permission.CORRESPONDENCE_REGISTER);
      if (confidentialHolders?.has(userId)) {
        permissions.push(Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL);
      }
      return canViewLetter({ id: userId, permissions }, letter, participants);
    });
    if (allowed.length !== userIds.length) {
      this.logger.warn(
        `Сбор: ${userIds.length - allowed.length} участников вне видимости письма ${letter.id} пропущены`,
      );
    }
    return allowed;
  }

  /**
   * Проверка формы сдачи коллективной кнопки письма (#464, security):
   * выполняется до фиксации отметки и закрытия раунда — ошибка не приводит к
   * зависшему состоянию раунда. Запрещает недоступный способ `esign` (422) и
   * попытку указать чужого `actorUserId` в коллективной кнопке (403).
   */
  async submitEffects(
    _tx: TransactionClient,
    _record: PressRecord,
    user: AuthUser,
    input: TransitionFormInput,
  ): Promise<PressSubmitEffects> {
    const confirm = input.confirmActor;
    if (confirm) {
      if (confirm.method === 'esign') {
        throw new DomainException(
          ErrorCode.VALIDATION_FAILED,
          'Electronic signature is not available yet',
          { field: 'confirmActor.method', reason: 'esign_unavailable' },
        );
      }
      if (confirm.actorUserId && confirm.actorUserId !== user.id) {
        throw DomainException.forbidden('Cannot confirm signature on behalf of another user');
      }
    }
    return { timeEntryId: null, fileCount: null };
  }

  liveIdsInStages(workflowId: string, stageIds: readonly string[]): Promise<string[]> {
    return this.hostRepo.liveIdsInStages(workflowId, stageIds);
  }

  openTransitionIdsForWorkflow(workflowId: string, tx?: TransactionClient): Promise<string[]> {
    return this.hostRepo.openTransitionIdsForWorkflow(workflowId, tx);
  }

  openRecordsForWorkflow(
    workflowId: string,
    tx?: TransactionClient,
  ): Promise<{ transitionId: string; number: number; title: string }[]> {
    return this.hostRepo.openRecordsForWorkflow(workflowId, tx);
  }

  /** Действующие из атрибута «Сотрудник»/«Сотрудники» с сохранением порядка. */
  private async fieldIds(
    tx: TransactionClient,
    letter: LetterDetailRow,
    fieldKey: string,
  ): Promise<string[]> {
    const fieldId = customFieldIdOfKey(fieldKey);
    if (fieldId === null) return [];
    const definitions = await this.customFields.definitions(
      { target: { kind: 'process_type', id: letter.typeId } },
      tx,
    );
    const definition = definitions.find((item) => item.id === fieldId);
    if (!definition || definition.type !== 'user') return [];
    const raw = (letter.customFields as Record<string, unknown>)[fieldId];
    const ids = Array.isArray(raw)
      ? raw.filter((value): value is string => typeof value === 'string')
      : typeof raw === 'string'
        ? [raw]
        : [];
    const active = new Set(await this.users.filterActiveUserIds(ids, tx));
    return ids.filter((id) => active.has(id));
  }
}

/** Строка письма → запись сбора (движок не знает остальных полей). */
function recordOf(letter: LetterDetailRow): PressRecord {
  return {
    id: letter.id,
    stageId: letter.stageId,
    workflowId: letter.workflowId,
    typeId: letter.typeId,
    projectId: letter.projectId,
    creatorId: letter.createdBy,
    systemState: letter.systemState,
  };
}
