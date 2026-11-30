import { Inject, Injectable } from '@nestjs/common';
import {
  CORRESPONDENCE_EVENTS,
  TASK_EVENTS,
  taskEventBaseSchema,
  type DomainEvent,
} from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  TASK_ORIGIN_READER,
  type TaskOriginReader,
} from '../../tasks/ports/task-origin-reader.port.js';
import { LettersRepository } from '../letters/letters.repository.js';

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
  ) {}

  async run(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = taskEventBaseSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const { taskId } = parsed.data;
    await this.txRunner.run(async (tx) => this.rebuild(tx, event, taskId));
  }

  /** Источник задачи — письмо: пересобрать роль `task` его кругом поручений. */
  private async rebuild(
    tx: TransactionClient,
    event: DomainEvent<Record<string, unknown>>,
    taskId: string,
  ): Promise<void> {
    const origin = await this.origins.originOf(taskId, tx);
    if (!origin || origin.kind !== 'letter') return;
    const people = await this.origins.participantsOfCreated({ kind: 'letter', id: origin.id }, tx);
    const { added, removed } = await this.letters.replaceParticipants(
      tx,
      origin.id,
      'task',
      people,
    );
    if (added.length === 0 && removed.length === 0) return;
    await this.events.emit(
      tx,
      CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
      { letterId: origin.id, added, removed },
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
