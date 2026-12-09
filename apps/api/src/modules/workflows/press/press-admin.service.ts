import { Inject, Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  ErrorCode,
  pressConfigSchema,
  pressEntryResultSchema,
  type AuthUser,
  type PressExcludeBody,
  type PressReturnBody,
  type PressRoundView,
} from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { withSavepoint } from '../../../core/database/savepoint.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  WORKFLOW_PRESS_HOSTS,
  type PressCategory,
  type PressRecord,
  type WorkflowPressHost,
  type WorkflowPressHosts,
} from '../../../core/ports/workflow-press-host.port.js';
import { WORKFLOW_ENGINE, type WorkflowEnginePort } from '../ports/workflow-engine.port.js';
import {
  WORKFLOW_RECORD_WRITER,
  type WorkflowRecordWriter,
} from '../ports/workflow-record-writer.port.js';
import { PressRepository } from './press.repository.js';
import { PressRoundsService } from './press-rounds.service.js';
import { isBroadcastPress } from './press-sources.service.js';

/**
 * Действия ответственного над открытым сбором (#434, #463): выборочный
 * возврат и снятие участников. Вынесено из PressService (I5): там остаются
 * сдача/отзыв участника, здесь — управление составом раунда. Все операции
 * идут в транзакции с блокировкой записи категории; снятие пишет журнал
 * `exclude`, возврат — `return`, и при достигнутом после снятия кворуме
 * движок выполняет переход. Право управлять сбором и события отдаёт хост
 * `WorkflowPressHost`.
 */
@Injectable()
export class PressAdminService {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly repo: PressRepository,
    private readonly rounds: PressRoundsService,
    @Inject(WORKFLOW_PRESS_HOSTS) private readonly hosts: WorkflowPressHosts,
    @Inject(WORKFLOW_RECORD_WRITER) private readonly records: WorkflowRecordWriter,
    private readonly moduleRef: ModuleRef,
  ) {}

  /** Движок — лениво: цикл провайдеров движок → адаптеры → сбор → движок (#463). */
  private get engine(): WorkflowEnginePort {
    return this.moduleRef.get<WorkflowEnginePort>(WORKFLOW_ENGINE, { strict: false });
  }

  returnEntries(
    user: AuthUser,
    category: PressCategory,
    recordId: string,
    body: PressReturnBody,
  ): Promise<PressRoundView | null> {
    return this.txRunner.run(async (tx) => this.returnInTx(tx, user, category, recordId, body));
  }

  /** Снятие участников сбора; повтор транзакции на deadlock, т.к. при кворуме запускается `engine.execute` (#1109). */
  excludeEntries(
    user: AuthUser,
    category: PressCategory,
    recordId: string,
    body: PressExcludeBody,
  ): Promise<PressRoundView | null> {
    return this.txRunner.runRetryable(async (tx) =>
      this.excludeInTx(tx, user, category, recordId, body),
    );
  }

  private async load(
    tx: TransactionClient,
    user: AuthUser,
    category: PressCategory,
    recordId: string,
  ): Promise<{
    host: WorkflowPressHost;
    record: PressRecord;
    round: NonNullable<Awaited<ReturnType<PressRepository['findOpenRound']>>>;
  }> {
    const host = this.hosts.get(category);
    const record = await host.lockForPress(tx, recordId);
    if (!(await host.canManage(tx, record, user))) {
      throw DomainException.forbidden('Press action is not allowed');
    }
    const round = await this.repo.findOpenRound(tx, category, recordId);
    if (!round || round.stageId !== record.stageId) {
      throw DomainException.notFound('Press round not found');
    }
    return { host, record, round };
  }

  private async returnInTx(
    tx: TransactionClient,
    user: AuthUser,
    category: PressCategory,
    recordId: string,
    body: PressReturnBody,
  ): Promise<PressRoundView | null> {
    const { host, record, round } = await this.load(tx, user, category, recordId);
    const requested = new Set(body.userIds);
    const targets = round.entries.filter(
      (item) => requested.has(item.userId) && item.state === 'pressed',
    );
    if (targets.length === 0) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'No pressed entries to return', {
        userIds: body.userIds,
      });
    }
    for (const target of targets) {
      await this.repo.updateEntry(tx, target.id, {
        state: 'returned',
        returnReason: body.reason,
      });
      await this.records.write(tx, {
        entityKind: category,
        entityId: recordId,
        transitionId: round.transitionId,
        stageId: round.stageId,
        actorId: user.id,
        recordKind: 'return',
        participantId: target.userId,
        comment: body.reason,
        fields: { reason: body.reason },
      });
    }
    const config = pressConfigSchema.parse(round.config);
    await host.events.updated(tx, record, user.id, round, config);
    await host.events.returned(
      tx,
      record,
      user.id,
      round,
      targets.map((target) => target.userId),
      body.reason,
      isBroadcastPress(config),
    );
    return this.rounds.viewForRecord(category, recordId, round.stageId, user.id, true, tx);
  }

  private async excludeInTx(
    tx: TransactionClient,
    user: AuthUser,
    category: PressCategory,
    recordId: string,
    body: PressExcludeBody,
  ): Promise<PressRoundView | null> {
    const { host, record, round } = await this.load(tx, user, category, recordId);
    const requested = new Set(body.userIds);
    const targets = round.entries.filter(
      (item) => requested.has(item.userId) && item.state !== 'excluded',
    );
    if (targets.length === 0) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'No entries to exclude', {
        userIds: body.userIds,
      });
    }
    const activeCount = round.entries.filter((item) => item.state !== 'excluded').length;
    if (targets.length === activeCount) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'At least one press participant must remain',
        { userIds: body.userIds },
      );
    }
    const targetIds = new Set(targets.map((target) => target.id));
    for (const target of targets) {
      await this.repo.updateEntry(tx, target.id, {
        state: 'excluded',
        returnReason: body.reason,
      });
      await this.records.write(tx, {
        entityKind: category,
        entityId: recordId,
        transitionId: round.transitionId,
        stageId: round.stageId,
        actorId: user.id,
        recordKind: 'exclude',
        participantId: target.userId,
        comment: body.reason,
        fields: { reason: body.reason },
      });
    }
    const active = round.entries.filter(
      (entry) => !targetIds.has(entry.id) && entry.state !== 'excluded',
    );
    const pressed = active.filter((entry) => entry.state === 'pressed').length;
    const total = active.length;
    const config = pressConfigSchema.parse(round.config);
    await host.events.updated(tx, record, user.id, { entries: active }, config);
    const required =
      config.quorum.kind === 'all'
        ? total
        : config.quorum.kind === 'any'
          ? 1
          : Math.min(config.quorum.count, total);
    if (pressed >= required) {
      // Кворум собран снятием: итогом становится последняя СДАННАЯ отметка
      // (решение владельца 3A) — иначе задача закрывалась без результата.
      const lastPressed = active
        .filter((entry) => entry.state === 'pressed')
        .sort((a, b) => (a.pressedAt?.getTime() ?? 0) - (b.pressedAt?.getTime() ?? 0))
        .at(-1);
      const closing: {
        result?: { text: string; messageIds: string[]; attachmentIds: string[] };
        comment?: string;
        confirmActor?: { method: 'paper' | 'esign'; actorUserId?: string };
      } = {};
      if (lastPressed?.result) {
        const result = pressEntryResultSchema.parse(lastPressed.result);
        closing.result = {
          text: result.text,
          messageIds: result.messageIds,
          attachmentIds: result.attachmentIds,
        };
      }
      const input = lastPressed?.input as {
        comment?: string;
        confirmActor?: { method: 'paper' | 'esign'; actorUserId?: string };
      } | null;
      const comment = input?.comment?.trim();
      if (comment) closing.comment = comment;
      // BIZ-05: пробрасываем `confirmActor` последней отметки, как в `PressService.submit`.
      if (input?.confirmActor) closing.confirmActor = input.confirmActor;
      await this.repo.completeRound(tx, round.id, new Date());
      // BIZ-05: изолируем авто-переход в SAVEPOINT, чтобы провал гейта не откатывал
      // снятие участника и закрытие раунда — вместо 409/500 шлём `completionBlocked`.
      try {
        await withSavepoint(tx, 'press_exclude_completion', () =>
          this.engine.execute(
            tx,
            recordId,
            category,
            user,
            { transitionId: round.transitionId },
            {
              pressCompletion: true,
              ...(Object.keys(closing).length > 0 ? { form: closing } : {}),
            },
          ),
        );
      } catch (error) {
        if (!(error instanceof DomainException)) throw error;
        const details = error.details?.reasons;
        const labels = host.reasons.gateLabels;
        const reasons = Array.isArray(details)
          ? details.map((reason) => {
              const kind =
                reason && typeof reason === 'object' && 'kind' in reason
                  ? String((reason as { kind: unknown }).kind)
                  : '';
              return labels[kind] ?? error.message;
            })
          : [error.message];
        await host.events.completionBlocked(tx, record, user.id, round, reasons);
      }
      return null;
    }
    return this.rounds.viewForRecord(category, recordId, round.stageId, user.id, true, tx);
  }
}
