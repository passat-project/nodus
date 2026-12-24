import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CORRESPONDENCE_EVENTS,
  TASK_EVENTS,
  taskEventBaseSchema,
  type DomainEvent,
} from '@nodus/contracts';

import { isTransientPgError, withSavepoint } from '../../../core/database/savepoint.js';
import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  TASK_ORIGIN_READER,
  type TaskOriginReader,
} from '../../tasks/ports/task-origin-reader.port.js';
import { WORKFLOW_PRESS, type WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import { LettersRepository } from '../letters/letters.repository.js';
import { LetterAudienceService } from './letter-audience.service.js';

/**
 * Круг письма: участники поручений (#463). Люди задач, созданных из письма
 * (постановщик, ответственный, соисполнители, наблюдатели), — производные
 * строки `letter_participants` с ролью `task`: они видят письмо и его чат,
 * кнопок не ждут. Таблиц задач обработчик не читает — только порт
 * `TASK_ORIGIN_READER` (I3), пересборка идемпотентна: событие повторяется
 * сколько угодно раз, набор сравнивается с текущим.
 */
@Injectable()
export class LetterAssignmentMembersRunner {
  constructor(
    private readonly txRunner: TransactionRunner,
    @Inject(TASK_ORIGIN_READER) private readonly origins: TaskOriginReader,
    private readonly letters: LettersRepository,
    private readonly events: EventBus,
    // Открытый раунд сбора письма (#434, #463): новый человек круга входит
    // в снимок раунда отметкой «ждём», если источник кнопки его включает.
    @Inject(WORKFLOW_PRESS) private readonly press: WorkflowPress,
    @Optional() private readonly audience?: LetterAudienceService,
  ) {}

  async run(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = taskEventBaseSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const { taskId } = parsed.data;
    const runTx = this.txRunner.runRetryable
      ? this.txRunner.runRetryable.bind(this.txRunner)
      : this.txRunner.run.bind(this.txRunner);
    await runTx(async (tx) => this.rebuild(tx, event, taskId));
  }

  /** Источник задачи — письмо: пересобрать роль `task` его кругом поручений. */
  private async rebuild(
    tx: TransactionClient,
    event: DomainEvent<Record<string, unknown>>,
    taskId: string,
  ): Promise<void> {
    const origin = await this.origins.originOf(taskId, tx);
    if (!origin || origin.kind !== 'letter') return;
    // Блокируем строку письма на время пересборки участников (DATA-08):
    // параллельные события создания/передачи поручений не ломают набор `task`.
    await this.letters.lock(tx, origin.id);
    // Проверяем существование и отсутствие мягкого удаления под FOR UPDATE,
    // чтобы не падать с FK-ошибкой P2003 на удалённом письме.
    const letter =
      typeof this.letters.findDetailById === 'function'
        ? await this.letters.findDetailById(origin.id, tx)
        : undefined;
    if (letter === null || (letter !== undefined && letter.deletedAt !== null)) return;
    const people = await this.origins.participantsOfCreated({ kind: 'letter', id: origin.id }, tx);
    const { added, removed } = await this.letters.replaceParticipants(
      tx,
      origin.id,
      'task',
      people,
    );
    if (added.length === 0 && removed.length === 0) return;
    // Открытый раунд сбора (#434, #463, BIZ-05): сначала добавляем новых людей круга,
    // затем снимаем вышедших через `syncRemoved` (в SAVEPOINT, чтобы бизнес-отказ сбора
    // не блокировал обновление состава письма). Транзиентные PG-ошибки пробрасываются.
    for (const userId of added) {
      await this.press.syncAdded(tx, 'letter', origin.id, userId);
    }
    if (removed.length > 0 && typeof this.press.syncRemoved === 'function') {
      const syncActorId = event.actorId ?? letter?.createdBy ?? null;
      if (syncActorId) {
        await withSavepoint(tx, `lpr_${origin.id.slice(0, 8)}`, () =>
          this.press.syncRemoved(tx, 'letter', origin.id, removed, {
            id: syncActorId,
            permissions: [],
          }),
        ).catch((error: unknown) => {
          if (isTransientPgError(error)) throw error;
          return undefined;
        });
      }
    }
    const routing =
      this.audience && letter
        ? await this.audience.routingFor(letter, tx, [...added, ...removed])
        : {};
    await this.events.emit(
      tx,
      CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
      { letterId: origin.id, added, removed, ...routing },
      {
        actorId: event.actorId ?? undefined,
        aggregateType: 'letter',
        aggregateId: origin.id,
      },
    );
  }
}

/** Поручение создано — его люди входят в круг письма. */
@Injectable()
export class LetterAssignmentCreatedHandler {
  static readonly eventType = TASK_EVENTS.CREATED;
  constructor(private readonly runner: LetterAssignmentMembersRunner) {}
  handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    return this.runner.run(event);
  }
}

/** Сменился ответственный поручения. */
@Injectable()
export class LetterAssignmentAssignedHandler {
  static readonly eventType = TASK_EVENTS.ASSIGNED;
  constructor(private readonly runner: LetterAssignmentMembersRunner) {}
  handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    return this.runner.run(event);
  }
}

/** Сменились соисполнители/наблюдатели поручения. */
@Injectable()
export class LetterAssignmentParticipantsHandler {
  static readonly eventType = TASK_EVENTS.PARTICIPANTS_CHANGED;
  constructor(private readonly runner: LetterAssignmentMembersRunner) {}
  handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    return this.runner.run(event);
  }
}

/** Поручение удалено — его люди выходят из круга письма. */
@Injectable()
export class LetterAssignmentDeletedHandler {
  static readonly eventType = TASK_EVENTS.DELETED;
  constructor(private readonly runner: LetterAssignmentMembersRunner) {}
  handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    return this.runner.run(event);
  }
}
