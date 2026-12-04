import { Inject, Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  pressConfigSchema,
  pressEntryResultSchema,
  ui,
  type PressEntryResult,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { WorkflowActor } from '../../../core/ports/workflow-entity.port.js';
import {
  WORKFLOW_PRESS_HOSTS,
  type PressCategory,
  type WorkflowPressHosts,
} from '../../../core/ports/workflow-press-host.port.js';
import { WORKFLOW_ENGINE, type WorkflowEnginePort } from '../ports/workflow-engine.port.js';
import {
  WORKFLOW_RECORD_WRITER,
  type WorkflowRecordWriter,
} from '../ports/workflow-record-writer.port.js';
import { PressRepository } from './press.repository.js';
import { PressSourcesService } from './press-sources.service.js';

/**
 * Живой состав раунда сбора (#965, обобщено по категориям #463): синхронизация
 * участников и результата карточки с открытым раундом. Вынесено из
 * PressRoundsService (I5): там жизненный цикл/старт, здесь — точечные изменения
 * уже открытого раунда.
 */
@Injectable()
export class PressRosterService {
  constructor(
    private readonly repo: PressRepository,
    private readonly sources: PressSourcesService,
    @Inject(WORKFLOW_PRESS_HOSTS) private readonly hosts: WorkflowPressHosts,
    @Inject(WORKFLOW_RECORD_WRITER) private readonly records: WorkflowRecordWriter,
    private readonly moduleRef: ModuleRef,
  ) {}

  /**
   * Состав записи изменился: убираем из открытого раунда тех, кого больше
   * не даёт источник кнопки. Отметка становится `excluded` (остаётся в
   * аудите, но пропадает из выдачи/кворума), время и результат не теряются.
   * При достигнутом кворуме переход выполняется штатным путём; сбой гейтов
   * не откатывает изменение состава записи.
   */
  async syncRemoved(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    userIds: readonly string[],
    actor: WorkflowActor,
    reason = ui.tasks.press.removedFromTaskReason,
  ): Promise<void> {
    if (userIds.length === 0) return;
    const round = await this.repo.findOpenRound(tx, category, recordId);
    if (!round) return;
    const config = pressConfigSchema.parse(round.config);
    const resolved = await this.sources.resolve(tx, category, recordId, config);
    const allowed = new Set(resolved.map((entry) => entry.userId));
    const wanted = new Set(userIds);
    const targets = round.entries.filter(
      (entry) =>
        wanted.has(entry.userId) && entry.state !== 'excluded' && !allowed.has(entry.userId),
    );
    if (targets.length === 0) return;

    const host = this.hosts.get(category);
    const record = await host.record(tx, recordId);
    if (!record) return;
    const targetIds = new Set(targets.map((entry) => entry.id));
    for (const target of targets) {
      await this.repo.updateEntry(tx, target.id, {
        state: 'excluded',
        returnReason: reason,
      });
      await this.records.write(tx, {
        entityKind: category,
        entityId: recordId,
        transitionId: round.transitionId,
        stageId: round.stageId,
        actorId: actor.id,
        recordKind: 'exclude',
        participantId: target.userId,
        comment: reason,
        fields: { reason },
      });
    }

    const active = round.entries.filter(
      (entry) => entry.state !== 'excluded' && !targetIds.has(entry.id),
    );
    if (active.length === 0) {
      await this.repo.cancelOpenRound(tx, category, recordId, new Date());
      return;
    }
    await host.events.updated(tx, record, actor.id, { entries: active }, config);

    const pressed = active.filter((entry) => entry.state === 'pressed').length;
    const total = active.length;
    const required =
      config.quorum.kind === 'all'
        ? total
        : config.quorum.kind === 'any'
          ? 1
          : Math.min(config.quorum.count, total);
    if (pressed < required) return;

    const lastPressed = active
      .filter((entry) => entry.state === 'pressed')
      .sort((a, b) => (a.pressedAt?.getTime() ?? 0) - (b.pressedAt?.getTime() ?? 0))
      .at(-1);
    const closing: {
      result?: { text: string; messageIds: string[]; attachmentIds: string[] };
      comment?: string;
    } = {};
    if (lastPressed?.result) {
      const result = pressEntryResultSchema.parse(lastPressed.result);
      closing.result = {
        text: result.text,
        messageIds: result.messageIds,
        attachmentIds: result.attachmentIds,
      };
    }
    const input = lastPressed?.input as { comment?: string } | null;
    const comment = input?.comment?.trim();
    if (comment) closing.comment = comment;

    await this.repo.completeRound(tx, round.id, new Date());
    // Ленивое получение движка: адаптер сам вызывает syncRemoved — прямой инжект замкнул бы цикл.
    const engine = this.moduleRef.get<WorkflowEnginePort>(WORKFLOW_ENGINE, { strict: false });
    await tx.$executeRawUnsafe('SAVEPOINT press_auto_exclude');
    try {
      await engine.execute(
        tx,
        recordId,
        category,
        actor,
        { transitionId: round.transitionId },
        {
          pressCompletion: true,
          ...(Object.keys(closing).length > 0 ? { form: closing } : {}),
        },
      );
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT press_auto_exclude');
    } catch (error) {
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT press_auto_exclude');
      if (!(error instanceof DomainException)) throw error;
      await host.events.completionBlocked(tx, record, actor.id, round, [error.message]);
    }
  }

  /** Добавленный участник входит в открытый раунд отметкой «ждём»: источник
   *  раунда решается заново, но только для этого человека. */
  async syncAdded(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    userId: string,
  ): Promise<void> {
    const round = await this.repo.findOpenRound(tx, category, recordId);
    if (!round) return;
    const config = pressConfigSchema.parse(round.config);
    const resolved = await this.sources.resolve(tx, category, recordId, config);
    // Смена роли (соисполнитель → наблюдатель) вызывает syncAdded следом за
    // syncRemoved: источник уже не отдаёт человека — оставляем excluded (#965).
    if (!resolved.some((entry) => entry.userId === userId)) return;
    const existing = round.entries.find((entry) => entry.userId === userId);
    if (existing) {
      if (existing.state === 'excluded') {
        // Возвращённый из снятых начинает заново: старый результат/время
        // нажатия не должны показываться в «ждём» и попадать в кворум (#965).
        await this.repo.updateEntry(tx, existing.id, {
          state: 'waiting',
          returnReason: null,
          result: null,
          input: null,
          pressedAt: null,
        });
      }
      return;
    }
    const order = Math.max(-1, ...round.entries.map((entry) => entry.order)) + 1;
    await this.repo.addEntry(tx, round.id, userId, order);
  }

  /** Результат сохранили в карточке записи: обновляем проекцию в отметке
   *  автора, чтобы «Статусы участников» и CSV видели тот же результат (#965). */
  async syncResult(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    userId: string,
    result: PressEntryResult,
  ): Promise<void> {
    const round = await this.repo.findOpenRound(tx, category, recordId);
    if (!round) return;
    const entry = round.entries.find((item) => item.userId === userId);
    if (!entry || entry.state === 'excluded') return;
    await this.repo.updateEntry(tx, entry.id, { result });
  }
}
