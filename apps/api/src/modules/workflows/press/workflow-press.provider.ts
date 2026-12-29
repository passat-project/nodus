import { Injectable } from '@nestjs/common';
import {
  pressConfigSchema,
  type AuthUser,
  type PressEntryResult,
  type PressExcludeBody,
  type PressReturnBody,
  type PressRoundView,
  type TransitionFormInput,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { WorkflowActor } from '../../../core/ports/workflow-entity.port.js';
import type { PressCategory } from '../../../core/ports/workflow-press-host.port.js';
import { PressAdminService } from './press-admin.service.js';
import { PressRepository } from './press.repository.js';
import { PressRosterService } from './press-roster.service.js';
import { PressRoundsService } from './press-rounds.service.js';
import {
  isActivePressParticipant,
  openRoundSummaryOf,
  submittableIdsOfRound,
} from './press-submittable.js';
import { PressService } from './press.service.js';
import type {
  OpenRoundAwaitingBatchItem,
  OpenRoundBatchState,
  PressStageState,
  WorkflowPress,
} from './workflow-press.port.js';

/**
 * Реализация порта `WORKFLOW_PRESS` (#463): модули-владельцы записей получают
 * цикл сбора отметок только через интерфейс порта, доменные сервисы движка
 * наружу не экспортируются (ADR-0012). Категория записи приходит от
 * вызывающего: задачи передают `task`, письма — `letter`.
 */
@Injectable()
export class WorkflowPressProvider implements WorkflowPress {
  constructor(
    private readonly rounds: PressRoundsService,
    private readonly roster: PressRosterService,
    private readonly service: PressService,
    private readonly admin: PressAdminService,
    private readonly repo: PressRepository,
  ) {}

  ensureForStage(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    options?: {
      notify?: boolean;
      actorId?: string | null;
      returnUserIds?: readonly string[];
    },
  ): Promise<PressStageState> {
    return this.rounds.ensureForStage(tx, category, recordId, options);
  }

  cancelForRecord(tx: TransactionClient, category: PressCategory, recordId: string): Promise<void> {
    return this.rounds.cancelForRecord(tx, category, recordId);
  }

  syncRemoved(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    userIds: readonly string[],
    actor: WorkflowActor,
    reason?: string,
    options?: { skipAutoComplete?: boolean },
  ): Promise<void> {
    return this.roster.syncRemoved(tx, category, recordId, userIds, actor, reason, options);
  }

  syncAdded(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    userId: string,
  ): Promise<void> {
    return this.roster.syncAdded(tx, category, recordId, userId);
  }

  syncResult(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    userId: string,
    result: PressEntryResult,
  ): Promise<void> {
    return this.roster.syncResult(tx, category, recordId, userId, result);
  }

  hasOpenRound(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    stageId?: string,
  ): Promise<boolean> {
    return this.rounds.hasOpenRound(tx, category, recordId, stageId);
  }

  isParticipantInOpenRound(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    actorId: string,
    stageId?: string,
  ): Promise<boolean> {
    return this.rounds.isParticipantInOpenRound(tx, category, recordId, actorId, stageId);
  }

  submittableTransitionIds(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    actorId: string,
    stageId?: string,
  ): Promise<Set<string>> {
    return this.rounds.submittableTransitionIds(tx, category, recordId, actorId, stageId);
  }

  async openRoundStatesBatch(
    tx: TransactionClient,
    category: PressCategory,
    recordIds: readonly string[],
    actorId: string,
  ): Promise<Map<string, OpenRoundBatchState>> {
    const result = new Map<string, OpenRoundBatchState>();
    if (recordIds.length === 0) return result;
    const [rounds, completedStages] = await Promise.all([
      this.repo.findOpenRoundsBatch(tx, category, recordIds),
      typeof this.repo.findLatestCompletedStagesBatch === 'function'
        ? this.repo.findLatestCompletedStagesBatch(tx, category, recordIds, actorId)
        : Promise.resolve(new Map<string, { stageId: string; actorParticipant: boolean }>()),
    ]);
    for (const round of rounds) {
      const completed = completedStages.get(round.entityId);
      const completedStageId =
        typeof completed === 'string' ? completed : (completed?.stageId ?? null);
      const completedStageActorParticipant =
        typeof completed === 'string' ? false : Boolean(completed?.actorParticipant);
      result.set(round.entityId, {
        hasOpenRound: true,
        submittableTransitionIds: submittableIdsOfRound(round, actorId),
        openRound: openRoundSummaryOf(round, actorId),
        inOpenPress: isActivePressParticipant(round, actorId),
        completedStageId,
        completedStageActorParticipant,
      });
    }
    for (const [entityId, completed] of completedStages) {
      if (!result.has(entityId)) {
        const completedStageId = typeof completed === 'string' ? completed : completed.stageId;
        const completedStageActorParticipant =
          typeof completed === 'string' ? false : completed.actorParticipant;
        result.set(entityId, {
          hasOpenRound: false,
          submittableTransitionIds: new Set<string>(),
          openRound: null,
          inOpenPress: false,
          completedStageId,
          completedStageActorParticipant,
        });
      }
    }
    return result;
  }

  /** Батч открытых раундов для сводки ожидающих решения `TaskAwaitingSummary` (#2018). */
  async openRoundsAwaitingBatch(
    tx: TransactionClient | undefined,
    category: PressCategory,
    recordIds: readonly string[],
  ): Promise<Map<string, OpenRoundAwaitingBatchItem>> {
    const result = new Map<string, OpenRoundAwaitingBatchItem>();
    if (recordIds.length === 0) return result;
    const rounds = await this.repo.findOpenRoundsBatch(tx, category, recordIds);
    for (const round of rounds) {
      const parsed = pressConfigSchema.safeParse(round.config);
      if (!parsed.success) continue;
      result.set(round.entityId, {
        stageId: round.stageId,
        transitionName: round.transitionName,
        order: parsed.data.order,
        quorum: parsed.data.quorum,
        entries: round.entries.map((entry) => ({
          userId: entry.userId,
          order: entry.order,
          state: entry.state,
        })),
      });
    }
    return result;
  }

  viewForRecord(
    category: PressCategory,
    recordId: string,
    stageId: string,
    viewerId: string,
    canManage?: boolean,
    tx?: TransactionClient,
  ): Promise<PressRoundView | null> {
    return this.rounds.viewForRecord(category, recordId, stageId, viewerId, canManage, tx);
  }

  latestView(
    viewerId: string,
    category: PressCategory,
    recordId: string,
  ): Promise<PressRoundView | null> {
    return this.service.latestView(viewerId, category, recordId);
  }

  waitingRecordIds(category: PressCategory, userId: string): Promise<string[]> {
    return this.repo.waitingRecordIds(category, userId);
  }

  submit(
    user: AuthUser,
    category: PressCategory,
    recordId: string,
    input: TransitionFormInput,
  ): Promise<PressRoundView | null> {
    return this.service.submit(user, category, recordId, input);
  }

  withdraw(
    user: AuthUser,
    category: PressCategory,
    recordId: string,
  ): Promise<PressRoundView | null> {
    return this.service.withdraw(user, category, recordId);
  }

  returnEntries(
    user: AuthUser,
    category: PressCategory,
    recordId: string,
    body: PressReturnBody,
  ): Promise<PressRoundView | null> {
    return this.admin.returnEntries(user, category, recordId, body);
  }

  excludeEntries(
    user: AuthUser,
    category: PressCategory,
    recordId: string,
    body: PressExcludeBody,
  ): Promise<PressRoundView | null> {
    return this.admin.excludeEntries(user, category, recordId, body);
  }
}
