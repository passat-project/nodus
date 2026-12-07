import type { PinoLogger } from 'nestjs-pino';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { parseForm } from '../workflow/transition-form.js';
import { parsePress, parseRules } from '../workflow/transition-rules.js';
import { resolveCatalogRefs, type CatalogRefs } from './catalog-refs.js';
import type { CatalogRepository, CatalogStageData } from './catalog.repository.js';
import { stageDrift } from './catalog-seed.js';
import {
  catalogPostFunctions,
  type CatalogStage,
  type CatalogTransition,
} from './catalog-content.js';

/** Стадия засеяна; `restate` — каталог сменил её группу (задачи — фоном). */
export interface SeededStage {
  id: string;
  restate: boolean;
}

/** Идемпотентный посев одной стадии маршрута с расчётом дрейфа. */
export async function seedCatalogStage(
  repo: CatalogRepository,
  logger: PinoLogger,
  tx: TransactionClient,
  workflowId: string,
  s: CatalogStage,
  index: number,
): Promise<SeededStage> {
  const want: CatalogStageData = {
    name: s.name,
    color: s.color,
    sortOrder: index,
    systemState: s.systemState,
    outcome: s.outcome ?? null,
    resultIssued: s.resultIssued ?? false,
    readOnlyFields: [...(s.readOnlyFields ?? [])],
    isInitial: s.isInitial ?? false,
  };
  const found = await repo.findStage(tx, workflowId, s.code);
  if (!found) {
    const created = await repo.createStage(tx, workflowId, s.code, want);
    return { id: created.id, restate: false };
  }
  const foundReadOnly = Array.isArray(found.readOnlyFields)
    ? found.readOnlyFields.filter((v): v is string => typeof v === 'string')
    : [];
  const drift = stageDrift(
    {
      name: found.name,
      color: found.color,
      sortOrder: found.sortOrder,
      systemState: found.systemState,
      outcome: found.outcome,
      resultIssued: Boolean(found.resultIssued),
      readOnlyFields: foundReadOnly,
      isInitial: found.isInitial,
    },
    want,
  );
  if (drift) await repo.updateStage(tx, found.id, drift);
  const restate = drift?.systemState !== undefined;
  if (restate) {
    logger.warn(
      { workflow: workflowId, stage: s.code, systemState: want.systemState },
      'workflows: каталог сменил группу статуса — сущности пересчитаются фоном',
    );
  }
  return { id: found.id, restate };
}

/** Идемпотентный посев одной кнопки-перехода маршрута с резолвом ссылок каталога. */
export async function seedCatalogTransition(
  repo: CatalogRepository,
  tx: TransactionClient,
  workflowId: string,
  t: CatalogTransition,
  index: number,
  stageIds: Map<string, string>,
  refs: CatalogRefs,
  row: { id: string; exists: boolean },
): Promise<void> {
  const rules = await resolveCatalogRefs(
    { ...t.rules, steps: catalogPostFunctions(t, stageIds) },
    refs,
  );
  const data = {
    name: t.name,
    fromStageId: t.from === null ? null : stageIds.get(t.from)!,
    toStageId: stageIds.get(t.to)!,
    display: t.display,
    intent: t.intent ?? 'action',
    sortOrder: index,
    rules: parseRules(rules),
    form: parseForm(t.form ?? {}),
    press: parsePress(t.press ?? null),
  };
  if (row.exists) await repo.updateTransition(tx, row.id, data);
  else await repo.createTransition(tx, workflowId, t.code, data, row.id);
}
