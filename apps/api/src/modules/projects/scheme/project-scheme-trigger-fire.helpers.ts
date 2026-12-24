import type { PinoLogger } from 'nestjs-pino';
import type { ProjectSchemeEdge } from '@nodus/contracts';

import { AutomationContext } from '../../../core/automation/automation-context.js';
import { withSavepoint } from '../../../core/database/savepoint.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { ProjectWorkflowBridge } from '../../workflows/ports/project-workflow-bridge.port.js';
import type { ProjectSchemeEngineService } from './project-scheme-engine.service.js';
import {
  recordFieldChangedEdgeHit,
  recordSchemeTriggerRun,
  resolveSchemeDispatchKeys,
  resolveTriggerTargetFolders,
} from './project-scheme-trigger-ctx.helpers.js';
import type { LockedTriggerContext } from './project-scheme-trigger.helpers.js';
import { isSchemeCardActive, resolveTransparentTargets } from './scheme-graph.helpers.js';

/** Потолок глубины асинхронной цепочки авто-триггеров и авто-вех схемы (защита от циклов). */
const MAX_SCHEME_CHAIN = 4;

/** Зависимости исполнения авто-срабатывания целевой карточки схемы. */
export interface SchemeTriggerFireDeps {
  engine: ProjectSchemeEngineService;
  workflowBridge: ProjectWorkflowBridge;
  logger?: PinoLogger;
}

/** Пробрасывает связь через прозрачные выключенные узлы и запускает все целевые карточки. */
export async function dispatchSchemeEdgeTargetsInTx(
  deps: SchemeTriggerFireDeps,
  tx: TransactionClient,
  ctx: LockedTriggerContext,
  edge: ProjectSchemeEdge,
  sourceFolderId: string | null,
  sourceRecord: { kind: 'task' | 'project'; id: string },
  depth: number,
): Promise<boolean> {
  await recordFieldChangedEdgeHit(
    deps.workflowBridge,
    tx,
    ctx.project.workflowId,
    edge,
    sourceRecord,
  );
  const { targetCardIds, targetMilestoneTransitionIds } = resolveTransparentTargets({
    scheme: ctx.scheme,
    edge,
    projectValues: ctx.projectValues,
    nodesByTreeNodeId: ctx.nodesByTreeNodeId,
    fieldIdByNumber: ctx.fieldIdByNumber,
  });
  if (depth < MAX_SCHEME_CHAIN) {
    for (const targetCardId of targetCardIds) {
      await fireTargetCardInTx(
        deps,
        tx,
        ctx,
        edge,
        targetCardId,
        sourceFolderId,
        sourceRecord,
        depth,
      );
    }
  }
  return targetMilestoneTransitionIds.length > 0;
}

/** Создаёт работы целевой карточки в подходящих по LCA папках с учётом `joinMode`, `SAVEPOINT` и `via.chain`. */
export async function fireTargetCardInTx(
  deps: SchemeTriggerFireDeps,
  tx: TransactionClient,
  ctx: LockedTriggerContext,
  edge: ProjectSchemeEdge,
  targetCardId: string,
  sourceFolderId: string | null,
  sourceRecord: { kind: 'task' | 'project'; id: string },
  depth: number,
): Promise<void> {
  const { project, scheme, allNodes } = ctx;
  const card = scheme.cards.find((c) => c.id === targetCardId);
  if (!card || card.createdBy !== 'scheme') return;
  if (
    !isSchemeCardActive(scheme, card, ctx.projectValues, ctx.nodesByTreeNodeId, ctx.fieldIdByNumber)
  ) {
    return;
  }

  const { folderTree, targetFolders } = resolveTriggerTargetFolders(ctx, card, sourceFolderId);
  const nextChain = Math.min(depth + 1, 10);

  for (const targetFolder of targetFolders) {
    const keys = await resolveSchemeDispatchKeys({
      tx,
      workflowBridge: deps.workflowBridge,
      ctx,
      edge,
      card,
      targetFolder,
      folderTree,
      sourceRecord,
    });
    if (!keys) continue;
    try {
      // Изолируем запись дедупа и создание работы в `SAVEPOINT`: доменный отказ одного ребра
      // не откатывает соседние рёбра, вехи и держателей и не отправляет событие в DLQ.
      await withSavepoint(tx, 'scheme_card', async () => {
        const recorded = await recordSchemeTriggerRun(
          deps.workflowBridge,
          tx,
          project.workflowId,
          keys.ruleId,
          card.name,
          keys.dedupeRecord,
          keys.eventKey,
          'succeeded',
        );
        if (!recorded) return;

        await AutomationContext.run(
          {
            kind: 'rule',
            ruleId: project.id,
            ruleName: card.name,
            sourceKind: 'project',
            sourceId: project.id,
            cascade: true,
            chain: nextChain,
          },
          () =>
            deps.engine.createWorkForCardInTx({
              tx,
              project,
              card,
              folder: targetFolder,
              allNodes,
              creatorId: project.managerId,
              source: sourceRecord,
              stepId: keys.stepId,
              valueKey: keys.valueKey,
            }),
        );
      });
    } catch (err) {
      if (err instanceof DomainException) {
        deps.logger?.warn(
          { projectId: project.id, cardId: card.id, code: err.code },
          'Не удалось создать автоработу схемы — шаг пропущен',
        );
        await recordSchemeTriggerRun(
          deps.workflowBridge,
          tx,
          project.workflowId,
          keys.ruleId,
          card.name,
          keys.dedupeRecord,
          `skip:${keys.eventKey}`,
          'skipped',
          err.code,
        );
        continue;
      }
      throw err;
    }
  }
}
