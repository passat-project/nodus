import { forwardRef, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  DIRECTORY_EVENTS,
  ErrorCode,
  pressConfigSchema,
  type DomainEvent,
  type DomainEventHandler,
} from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  WORKFLOW_PRESS_HOSTS,
  type WorkflowPressHosts,
} from '../../../core/ports/workflow-press-host.port.js';
import {
  WORKFLOW_RECORD_WRITER,
  type WorkflowRecordWriter,
} from '../ports/workflow-record-writer.port.js';
import { PressMaintenanceJob } from './press-maintenance.job.js';
import { PressRepository } from './press.repository.js';

interface UserDeactivatedPayload {
  userId: string;
}

/** Проверяет, что запись-хост не найдена или уже удалена (`NOT_FOUND` / Prisma `P2025`). */
function isRecordMissingError(error: unknown): boolean {
  if (error instanceof DomainException && error.code === ErrorCode.NOT_FOUND) return true;
  if (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'P2025'
  ) {
    return true;
  }
  return false;
}

/**
 * Деактивация сотрудника (#434, В3; #463): из открытых раундов он снимается
 * автоматически с причиной категории, кворум пересчитывается. Массовый обход
 * выносится в BullMQ (`PressMaintenanceJob`), чтобы не блокировать `EventDispatcher`.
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
    @Optional()
    @Inject(forwardRef(() => PressMaintenanceJob))
    private readonly maintenance?: PressMaintenanceJob,
  ) {}

  async handle(event: DomainEvent<UserDeactivatedPayload>): Promise<void> {
    const { userId } = event.payload;
    if (!userId) return;
    if (this.maintenance?.isReady) {
      await this.maintenance.enqueueUserDeactivated(userId, event.id);
      return;
    }
    await this.processUserDeactivated(userId);
  }

  /** Снимает деактивированного сотрудника со всех его открытых раундов (вызывается из BullMQ или напрямую). */
  async processUserDeactivated(userId: string): Promise<void> {
    const rounds = await this.repo.findOpenRoundsForUser(userId);
    const runTx =
      typeof this.txRunner.runRetryable === 'function'
        ? this.txRunner.runRetryable.bind(this.txRunner)
        : this.txRunner.run.bind(this.txRunner);
    for (const round of rounds) {
      await runTx(async (tx) => this.excludeInTx(tx, round, userId));
    }
  }

  private async excludeInTx(
    tx: TransactionClient,
    roundRef: { id: string; entityKind: string; entityId: string },
    userId: string,
  ): Promise<void> {
    const host = this.hosts.get(roundRef.entityKind);
    let record: Awaited<ReturnType<typeof host.lockForPress>>;
    try {
      // DATA-07: сначала берём блокировку хоста, затем читаем свежий раунд под локом.
      record = await host.lockForPress(tx, roundRef.entityId);
    } catch (error) {
      // Если запись-хост уже удалена (например, письмо удалено как спам), отменяем
      // осиротевший раунд и не зацикливаем событие деактивации.
      if (isRecordMissingError(error)) {
        this.logger.warn(
          `Сбор ${roundRef.entityKind} ${roundRef.entityId}: запись удалена, отменяем осиротевший раунд ${roundRef.id}`,
        );
        if (typeof this.repo.cancelRound === 'function') {
          await this.repo.cancelRound(tx, roundRef.id, new Date());
        } else {
          await this.repo.cancelOpenRound(tx, roundRef.entityKind, roundRef.entityId, new Date());
        }
        return;
      }
      throw error;
    }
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
    const active = round.entries.filter((item) => item.state !== 'excluded');
    const total = active.length;
    const pressed = active.filter((item) => item.state === 'pressed').length;
    // DATA-07: если после деактивации не осталось активных участников (`total === 0`),
    // отменяем раунд и уведомляем ответственного.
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
    // Если запись стоит на паузе (стадия раунда отличается от текущей стадии записи),
    // не закрываем раунд досрочно — только обновляем состав и уведомляем клиентов.
    if (round.stageId !== record.stageId || record.systemState === 'paused') {
      await host.events.updated(tx, record, userId, { entries: active }, config);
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
    if (pressed < required) {
      // Эмитим `updated`, чтобы карточки и проекция «Мои действия» обновились без F5.
      await host.events.updated(tx, record, userId, { entries: active }, config);
      return;
    }

    // Кворум собран снятием: перехода «от имени» ответственного не делаем.
    await this.repo.completeRound(tx, round.id, new Date());
    await host.events.updated(tx, record, userId, { entries: active }, config);
    await host.events.completionBlocked(tx, record, null, round, [host.reasons.quorumAfterRemoval]);
  }
}
