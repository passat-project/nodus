import { Inject, Injectable, Optional } from '@nestjs/common';
import { CORRESPONDENCE_EVENTS, ErrorCode } from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { companyDate } from '../../../core/time/company-time.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  TASK_ORIGIN_READER,
  type TaskOriginReader,
} from '../../tasks/ports/task-origin-reader.port.js';
import { WORKFLOW_PRESS, type WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import { canRegisterLetters } from '../access/letter-access.js';
import { LetterAudienceService } from '../events/letter-audience.service.js';
import { LetterFieldsValidator, asDate } from './letter-fields.validator.js';
import type { LetterDetailRow } from './letter-row.js';
import { LettersRepository } from './letters.repository.js';

/** Изменение реквизитов резолюции письма (#463). Поля-люди — id сотрудника;
 *  `null` — очистить (адресат очищенным не бывает). `deadline` — ISO-момент:
 *  в колонку-дату письма он ложится днём по часовому поясу компании. */
export interface LetterResolutionChange {
  resolution?: string | null;
  executorId?: string | null;
  resolverId?: string | null;
  addresseeId?: string | null;
  deadline?: string | null;
  projectId?: string | null;
  observerIds?: string[];
  readerIds?: string[];
}

/** Изменение для события/истории (значения — id, ISO-дата). */
interface ResolutionFieldChange {
  field: string;
  from: unknown;
  to: unknown;
}

const isoDate = (value: Date | null): string | null =>
  value ? value.toISOString().slice(0, 10) : null;

/** Значение срока для колонки: `undefined` — не трогаем, `null` — очистить. */
function deadlineDay(deadline: string | null | undefined): string | null | undefined {
  if (deadline === undefined) return undefined;
  return deadline === null ? null : companyDate(new Date(deadline));
}

/**
 * Единый писатель реквизитов резолюции письма (#463): текст резолюции,
 * исполнитель письма, расписавший, адресат, срок ответа, проект и состав
 * наблюдателей/получателей ознакомления. Один путь для окна «На исполнение»,
 * шага «Изменить поля» и «Расписать сразу» — правила данных и события
 * одинаковы (как `LetterFieldsWriter` у атрибутов).
 *
 * Правила:
 * - люди — только действующие сотрудники (порт профилей), иначе 422
 *   `VALIDATION_FAILED` с `details.userIds`;
 * - адресат обязателен всегда: `null` — 422 (адресат меняется только до
 *   регистрации, этот инвариант держит вызывающий);
 * - проект после появления поручений — только чтение (422
 *   `VALIDATION_FAILED` с `details.field = 'project'`); до этого — та же
 *   проверка привязки, что у регистрации и PATCH (#52 Р5, #665);
 * - наблюдатели/получатели — производные строки `letter_participants`,
 *   пересобираются набором (`replaceParticipants`); с открытым раундом сбора
 *   согласуются как у задач (#434): добавленный входит отметкой «ждём»,
 *   снятие при открытом сборе — 409;
 * - `resolvedAt` — подпись резолюции: момент назначается при появлении
 *   расписавшего и при каждой новой редакции текста, снимается вместе с ним.
 *
 * Запись — `LettersRepository` в транзакции вызывающего (переход движка, шаг;
 * строка письма там залочена). Событий два: одно `letter_updated` на
 * скалярные реквизиты и одно `letter_participants_changed` на смену состава;
 * без изменений — ни записи, ни событий.
 */
@Injectable()
export class LetterResolutionWriter {
  constructor(
    private readonly letters: LettersRepository,
    private readonly events: EventBus,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Inject(TASK_ORIGIN_READER) private readonly origins: TaskOriginReader,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    private readonly validator: LetterFieldsValidator,
    // Открытый раунд сбора письма (#434, #463): снятый участник не должен
    // сохранить доступ через отметку — как у задач, снятие при сборе ждёт.
    @Inject(WORKFLOW_PRESS) private readonly press: WorkflowPress,
    @Optional() private readonly audience?: LetterAudienceService,
  ) {}

  async apply(
    tx: TransactionClient,
    letter: LetterDetailRow,
    change: LetterResolutionChange,
    actorId: string | null,
    actor?: { id: string; permissions: readonly string[] },
    opts?: { skipPressAutoComplete?: boolean },
  ): Promise<void> {
    await this.assertPeople(tx, change);
    await this.assertProject(tx, letter, change, actor);
    // BIZ-06.1 (решение A1): в секретном проекте все роли и участники письма обязаны входить в проект.
    const effectiveProjectId = change.projectId !== undefined ? change.projectId : letter.projectId;
    if (effectiveProjectId) {
      const nextAddressee =
        change.addresseeId !== undefined ? change.addresseeId : letter.addresseeId;
      const nextExecutor = change.executorId !== undefined ? change.executorId : letter.executorId;
      const nextResolver = change.resolverId !== undefined ? change.resolverId : letter.resolverId;
      // Читаем текущих участников письма (кроме ролей, которые полностью заменяются текущим изменением).
      const existingParticipants =
        typeof this.letters.participants === 'function'
          ? await this.letters.participants(letter.id, tx)
          : [];
      const keptParticipantIds = existingParticipants
        .filter((participant) => {
          if (change.observerIds !== undefined && participant.role === 'observer') return false;
          if (change.readerIds !== undefined && participant.role === 'reader') return false;
          return true;
        })
        .map((participant) => participant.userId);
      await this.validator.assertSecretProjectMembers?.(
        effectiveProjectId,
        [
          nextAddressee,
          nextExecutor,
          nextResolver,
          letter.signedById,
          letter.direction === 'outgoing' ? letter.createdBy : null,
          ...keptParticipantIds,
          ...(change.observerIds ?? []),
          ...(change.readerIds ?? []),
        ],
        tx,
        actor,
      );
    }
    const data: Prisma.LetterUncheckedUpdateInput = {};
    const changes: ResolutionFieldChange[] = [];
    const set = (field: string, current: unknown, next: unknown, apply: () => void): void => {
      if (next === undefined || next === current) return;
      changes.push({ field, from: current, to: next });
      apply();
    };
    set('resolution', letter.resolution, change.resolution, () => {
      data.resolution = change.resolution ?? null;
    });
    set('executorId', letter.executorId, change.executorId, () => {
      data.executorId = change.executorId ?? null;
    });
    set('resolverId', letter.resolverId, change.resolverId, () => {
      data.resolverId = change.resolverId ?? null;
    });
    // Подпись резолюции (#463): момент наложения — назначение расписавшего и
    // каждая новая редакция текста при уже назначенном; снятие расписавшего
    // убирает подпись. В событии/истории поля нет — это производная реквизита.
    const resolverAfter = change.resolverId === undefined ? letter.resolverId : change.resolverId;
    const resolverChanged =
      change.resolverId !== undefined && change.resolverId !== letter.resolverId;
    const textChanged = change.resolution !== undefined && change.resolution !== letter.resolution;
    if (resolverChanged || textChanged) {
      if (resolverAfter === null) {
        // Снятие расписавшего — подпись исчезает (без него она бессмысленна).
        if (letter.resolvedAt !== null) data.resolvedAt = null;
      } else {
        data.resolvedAt = new Date();
      }
    }
    set('addresseeId', letter.addresseeId, change.addresseeId, () => {
      data.addresseeId = change.addresseeId ?? null;
    });
    set('projectId', letter.projectId, change.projectId, () => {
      data.projectId = change.projectId ?? null;
    });
    // Срок письма один — `response_deadline`; сравнение по дню компании.
    set('responseDeadline', isoDate(letter.responseDeadline), deadlineDay(change.deadline), () => {
      data.responseDeadline = asDate(deadlineDay(change.deadline) ?? null);
    });
    // Наблюдатели и получатели ознакомления — строки участников: набор
    // пересобирается целиком, дифф уходит одним событием состава.
    const added: string[] = [];
    const removed: string[] = [];
    for (const [role, userIds] of [
      ['observer', change.observerIds],
      ['reader', change.readerIds],
    ] as const) {
      if (userIds === undefined) continue;
      const diff = await this.letters.replaceParticipants(tx, letter.id, role, userIds);
      added.push(...diff.added);
      removed.push(...diff.removed);
    }
    // Открытый раунд сбора письма (#434, #463, #965, BIZ-05): сначала добавляем новых
    // участников, затем снимаем старых — замена единственного участника не закрывает сбор.
    for (const userId of added) {
      await this.press.syncAdded(tx, 'letter', letter.id, userId);
    }
    if (removed.length > 0) {
      const syncActor = actor ?? { id: actorId ?? letter.createdBy, permissions: [] };
      if (opts?.skipPressAutoComplete) {
        await this.press.syncRemoved(tx, 'letter', letter.id, removed, syncActor, undefined, {
          skipAutoComplete: true,
        });
      } else {
        await this.press.syncRemoved(tx, 'letter', letter.id, removed, syncActor);
      }
    }
    if (Object.keys(data).length > 0) {
      await this.letters.update(tx, letter.id, data);
      const affectedPeople = [
        letter.addresseeId,
        letter.executorId,
        letter.resolverId,
        change.addresseeId,
        change.executorId,
        change.resolverId,
      ].filter((id): id is string => typeof id === 'string');
      const routing = this.audience
        ? await this.audience.routingFor(letter, tx, affectedPeople)
        : {};
      // Передаём fileIds при смене проекта, чтобы поиск и индекс хранилища обновили приватность вложений.
      const projectChanged = changes.some((item) => item.field === 'projectId');
      const letterFileIds =
        projectChanged && typeof this.letters.fileIds === 'function'
          ? await this.letters.fileIds(letter.id, tx)
          : undefined;
      await this.events.emit(
        tx,
        CORRESPONDENCE_EVENTS.LETTER_UPDATED,
        {
          letterId: letter.id,
          changes,
          ...(letterFileIds !== undefined ? { fileIds: letterFileIds } : {}),
          ...routing,
        },
        { actorId: actorId ?? undefined, aggregateType: 'letter', aggregateId: letter.id },
      );
    }
    if (added.length > 0 || removed.length > 0) {
      const routing = this.audience
        ? await this.audience.routingFor(letter, tx, [...added, ...removed])
        : {};
      await this.events.emit(
        tx,
        CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
        { letterId: letter.id, added, removed, ...routing },
        { actorId: actorId ?? undefined, aggregateType: 'letter', aggregateId: letter.id },
      );
    }
  }

  /** Люди резолюции — только действующие сотрудники; адресат не пустеет. */
  private async assertPeople(tx: TransactionClient, change: LetterResolutionChange): Promise<void> {
    if (change.addresseeId === null) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Letter addressee is required', {
        field: 'addresseeId',
      });
    }
    const ids = [
      ...(change.executorId ? [change.executorId] : []),
      ...(change.resolverId ? [change.resolverId] : []),
      ...(change.addresseeId ? [change.addresseeId] : []),
      ...(change.observerIds ?? []),
      ...(change.readerIds ?? []),
    ];
    const unique = [...new Set(ids)];
    if (unique.length === 0) return;
    const active = new Set(await this.profiles.filterActiveUserIds(unique, tx));
    const inactive = unique.filter((userId) => !active.has(userId));
    if (inactive.length > 0) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Letter people must be active employees',
        { userIds: inactive },
      );
    }
  }

  /** Проект письма (#463): после первого поручения — только чтение; до него
   *  те же проверки, что у регистрации и PATCH (#52 Р5, #665). */
  private async assertProject(
    tx: TransactionClient,
    letter: LetterDetailRow,
    change: LetterResolutionChange,
    actor?: { id: string; permissions: readonly string[] },
  ): Promise<void> {
    if (change.projectId === undefined || change.projectId === letter.projectId) return;
    const assignments = await this.origins.countCreatedFrom({ kind: 'letter', id: letter.id }, tx);
    if (assignments > 0) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Letter project is locked: assignments exist',
        { field: 'project' },
      );
    }
    if (change.projectId !== null) {
      if (actor && !canRegisterLetters(actor)) {
        await this.projects.assertTaskProjectVisible(actor, change.projectId, tx);
      } else {
        await this.projects.assertProjectAttachable(change.projectId, tx);
      }
      await this.validator.assertProjectAllowsType(letter.typeId, change.projectId);
    }
  }
}
