import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  DIRECTORY_EVENTS,
  pressConfigSchema,
  type DomainEvent,
  type DomainEventHandler,
} from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import {
  WORKFLOW_PRESS_HOSTS,
  type WorkflowPressHosts,
} from '../../../core/ports/workflow-press-host.port.js';
import {
  WORKFLOW_RECORD_WRITER,
  type WorkflowRecordWriter,
} from '../ports/workflow-record-writer.port.js';
import { PressRepository } from './press.repository.js';

interface UserDeactivatedPayload {
  userId: string;
}

/**
 * Деактивация сотрудника (#434, В3; #463): из открытых раундов он снимается
 * автоматически с причиной категории, кворум пересчитывается. Раунды всех
 * категорий: хост выбирается по `entity_kind` раунда. Если после снятия
 * кворум собран — раунд закрывается и ответственный получает уведомление
 * (как В1); перехода «от имени» ответственного не делаем.
 */
@Injectable()
export class UserDeactivatedPressHandler implements DomainEventHandler<UserDeactivatedPayload> {
  static readonly eventType = DIRECTORY_EVENTS.USER_DEACTIVATED;

  private readonly logger = new Logger(UserDeactivatedPressHandler.name);

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly repo: PressRepository,
    @Inject(WORKFLOW_PRESS_HOSTS) private readonly hosts: WorkflowPressHosts,
    @Inject(WORKFLOW_RECORD_WRITER) private readonly records: WorkflowRecordWriter,
  ) {}

  async handle(event: DomainEvent<UserDeactivatedPayload>): Promise<void> {
    const { userId } = event.payload;
    if (!userId) return;
    const rounds = await this.repo.findOpenRoundsForUser(userId);
    for (const round of rounds) {
      await this.txRunner.run(async (tx) => this.excludeInTx(tx, round, userId));
    }
  }

  private async excludeInTx(
    tx: TransactionClient,
    roundRef: { id: string; entityKind: string; entityId: string },
    userId: string,
  ): Promise<void> {
    // DATA-07: сначала берём блокировку хоста, затем читаем свежий раунд под локом
    // (исключает stale read и гонку с параллельной сдачей отметки или закрытием).
    const host = this.hosts.get(roundRef.entityKind);
    const record = await host.lockForPress(tx, roundRef.entityId);
    const round = await this.repo.findRoundById(tx, roundRef.id);
    if (!round || round.completedAt || round.cancelledAt) return;
    const entry = round.entries.find((item) => item.userId === userId);
    if (!entry || entry.state === 'excluded') return;
    await this.repo.updateEntry(tx, entry.id, {
      state: 'excluded',
      returnReason: host.reasons.deactivated,
      timeEntryId: null,
    });
    entry.state = 'excluded';
    await this.records.write(tx, {
      entityKind: round.entityKind,
      entityId: round.entityId,
      transitionId: round.transitionId,
      stageId: round.stageId,
      actorId: null,
      recordKind: 'exclude',
      participantId: userId,
      comment: host.reasons.deactivated,
    });
    const config = pressConfigSchema.parse(round.config);
    const total = round.entries.filter((item) => item.state !== 'excluded').length;
    const pressed = round.entries.filter((item) => item.state === 'pressed').length;
    // DATA-07: если после деактивации в раунде не осталось ни одного активного
    // участника (`total === 0`), раунд не считается «пройденным 0/0» и не зависает
    // навечно для кворума `any` — отменяем раунд и уведомляем ответственного.
    if (total === 0) {
      this.logger.log(
        `Сбор ${round.entityKind} ${round.entityId}: снят последний участник ${userId} — раунд отменён`,
      );
      if (typeof this.repo.cancelRound === 'function') {
        await this.repo.cancelRound(tx, round.id, new Date());
      } else {
        await this.repo.cancelOpenRound(tx, round.entityKind, round.entityId, new Date());
      }
      await host.events.completionBlocked(tx, record, null, round, [host.reasons.deactivated]);
      return;
    }
    const required =
      config.quorum.kind === 'all'
        ? total
        : config.quorum.kind === 'any'
          ? 1
          : Math.min(config.quorum.count, total);
    this.logger.log(
      `Сбор ${round.entityKind} ${round.entityId}: снят деактивированный ${userId}; ${pressed}/${required}`,
    );
    if (pressed < required) return;

    // Кворум собран снятием: перехода «от имени» ответственного не делаем
    // (это подмена личности в журнале/событиях). Раунд закрывается, кнопка
    // становится обычной — ответственный нажимает сам.
    await this.repo.completeRound(tx, round.id, new Date());
    await host.events.completionBlocked(tx, record, null, round, [host.reasons.quorumAfterRemoval]);
  }
}
