import type { ProcessCategory, ProjectCompositionInput, WorkflowStep } from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import type { WorkflowActor } from '../../../../core/ports/workflow-entity.port.js';
import type { WorkflowEnginePort } from '../../ports/workflow-engine.port.js';
import type { ConditionBatchCache } from '../conditions/evaluator.service.js';
import type { StepOwner, StepRunContext, StepRunner } from './step-runner.service.js';

/** Шаги кнопки (#634): хозяин — запись, у которой нажали; перевод записей
 *  шагом — тот же движок от имени системы (каскад ограничен глубиной, а
 *  наследованный `chain`, `budget` и `sharedCache` сохраняются на всю цепочку). */
export async function runButtonSteps(
  runner: StepRunner,
  engine: Pick<WorkflowEnginePort, 'execute'>,
  tx: TransactionClient,
  entityId: string,
  category: ProcessCategory,
  actor: WorkflowActor,
  steps: readonly WorkflowStep[],
  owner: StepOwner,
  depth: number,
  inputs?: StepRunContext['inputs'],
  chain?: number,
  projectComposition?: ProjectCompositionInput,
  cascade?: { budget?: { opsRemaining: number }; sharedCache?: unknown },
): Promise<void> {
  if (category !== 'task' && category !== 'letter' && category !== 'project') return;
  await runner.run(tx, steps, {
    host: { kind: category, id: entityId },
    actor,
    owner,
    depth,
    ...(chain !== undefined ? { chain } : {}),
    ...(cascade?.budget ? { budget: cascade.budget } : {}),
    ...(cascade?.sharedCache ? { sharedCache: cascade.sharedCache as ConditionBatchCache } : {}),
    ...(inputs ? { inputs } : {}),
    ...(projectComposition ? { projectComposition } : {}),
    transition: async (innerTx, record, choice, o) => {
      await engine.execute(innerTx, record.id, record.kind, actor, choice, {
        ...(o.form ? { form: o.form } : {}),
        automation: {
          depth: o.depth,
          runSteps: o.runSteps,
          ...(o.chain !== undefined ? { chain: o.chain } : {}),
          ...(o.budget ? { budget: o.budget } : {}),
          ...(o.sharedCache ? { sharedCache: o.sharedCache } : {}),
        },
      });
    },
  });
}
