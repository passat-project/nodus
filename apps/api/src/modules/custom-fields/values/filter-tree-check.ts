import {
  extractActorTokens,
  isFilterableRefType,
  normalizeFilterTree,
  type AuthUser,
  type CustomFieldValue,
  type FilterGroup,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { ListCfDef } from '../../../core/lists/list-ext-sql.js';
import {
  EMPTY_RESOLVED_ACTORS,
  type FilterActorResolver,
} from '../../../core/ports/filter-actor-resolver.port.js';
import type {
  FilterTreeEvalCapability,
  FilterTreeEvalContext,
} from '../../../core/ports/filter-tree-eval.port.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import type { RegistryReader } from '../../registries/ports/registry-reader.port.js';
import type { DefinitionFacts } from './value-validator.js';

/** Набор портов, поддерживающих оценку `settings.filterTree` по 7 ссылочным типам (#1749). */
export interface FilterTreeEvalPorts {
  project?: FilterTreeEvalCapability;
  task?: FilterTreeEvalCapability;
  letter?: FilterTreeEvalCapability;
  counterparty?: FilterTreeEvalCapability;
  user?: FilterTreeEvalCapability;
  node?: FilterTreeEvalCapability;
  registry_row?: FilterTreeEvalCapability;
}

/**
 * Оценивает `settings.filterTree` для вновь добавляемых (не `preserved`, не `trusted`)
 * значений ссылочных атрибутов (#1749).
 *
 * ВАЖНО (I8 — защита от оракула): на вход передаются только ID, которые нужно
 * проверить после проверки прав доступа; каждый порт дополнительно фильтрует
 * поверх собственного `rbacWhere`.
 */
export async function evaluateFieldFilters(params: {
  checkable: ReadonlyArray<{ definition: DefinitionFacts; value: CustomFieldValue }>;
  allDefinitions: ReadonlyArray<DefinitionFacts>;
  isFieldTrusted: (fieldId: string) => boolean;
  scalarIds: (value: CustomFieldValue) => string[];
  preservedIdsByField?: ReadonlyMap<string, ReadonlySet<string>>;
  actor?: ProjectActor;
  actorResolver?: FilterActorResolver;
  ports: FilterTreeEvalPorts;
  tx?: TransactionClient;
}): Promise<Map<string, ReadonlySet<string>>> {
  const result = new Map<string, ReadonlySet<string>>();
  if (!params.actor) return result;

  const jobs: Array<{
    definition: DefinitionFacts;
    tree: FilterGroup;
    ids: string[];
    port: FilterTreeEvalCapability;
  }> = [];

  for (const { definition, value } of params.checkable) {
    if (params.isFieldTrusted(definition.id)) continue;
    if (!isFilterableRefType(definition.type)) continue;
    const tree = normalizeFilterTree(definition.settings.filterTree ?? null);
    if (!tree) continue;
    const port = params.ports[definition.type];
    if (!port?.filterMatchingIds) continue;
    const preserved = params.preservedIdsByField?.get(definition.id);
    const ids = params.scalarIds(value).filter((id) => !preserved?.has(id));
    if (ids.length === 0) continue;
    jobs.push({ definition, tree, ids, port });
  }

  if (jobs.length === 0) return result;

  const tokens = extractActorTokens(jobs.map((j) => j.tree));
  const resolvedActors =
    tokens.length > 0 && params.actorResolver
      ? await params.actorResolver.resolveTokens(params.actor as AuthUser, tokens)
      : EMPTY_RESOLVED_ACTORS;

  const defsMap = new Map<string, ListCfDef>(params.allDefinitions.map((d) => [d.id, d]));
  const now = new Date();

  const matches = await Promise.all(
    jobs.map(async (job) => {
      const ctx: FilterTreeEvalContext & { filterTree: FilterGroup } = {
        actor: params.actor!,
        filterTree: job.tree,
        defs: defsMap,
        resolvedActors,
        now,
        registryId: job.definition.settings.registryId,
        tx: params.tx,
      };
      const matched = await job.port.filterMatchingIds!(job.ids, ctx);
      return [job.definition.id, matched] as const;
    }),
  );

  for (const [fieldId, matched] of matches) {
    result.set(fieldId, matched);
  }
  return result;
}

/** Батч-проверка строк реестров с группировкой по `registryId` (без N+1, #1748). */
export async function checkRegistryBatches(
  registries: RegistryReader | undefined,
  checks: ReadonlyArray<{ fieldId: string; rowId: string; registryId: string }>,
  isFieldTrusted: (fieldId: string) => boolean,
  actor?: ProjectActor,
  tx?: TransactionClient,
): Promise<ReadonlySet<string>> {
  if (!registries || checks.length === 0) return new Set();
  const ok = new Set<string>();
  const byGroup = new Map<
    string,
    {
      registryId: string;
      trusted: boolean;
      items: Array<{ fieldId: string; rowId: string; registryId: string }>;
    }
  >();
  for (const item of checks) {
    const t = isFieldTrusted(item.fieldId);
    const key = `${t ? 't' : 'a'}:${item.registryId}`;
    const bucket = byGroup.get(key) ?? { registryId: item.registryId, trusted: t, items: [] };
    bucket.items.push(item);
    byGroup.set(key, bucket);
  }
  await Promise.all(
    [...byGroup.values()].map(async (bucket) => {
      const rowIds = [...new Set(bucket.items.map((i) => i.rowId))];
      let matched: ReadonlySet<string>;
      if (bucket.trusted && registries.rowsExistInRegistry) {
        matched = await registries.rowsExistInRegistry(rowIds, bucket.registryId, tx);
      } else if (!bucket.trusted && actor && registries.rowsVisibleFor) {
        matched = await registries.rowsVisibleFor(rowIds, bucket.registryId, actor, tx);
      } else {
        const list = await Promise.all(
          rowIds.map(async (rowId) => {
            const pass = bucket.trusted
              ? Boolean(await registries.rowExistsInRegistry?.(rowId, bucket.registryId, tx))
              : actor
                ? await registries.rowVisibleFor(rowId, bucket.registryId, actor, tx)
                : false;
            return pass ? rowId : null;
          }),
        );
        matched = new Set(list.filter((id): id is string => id !== null));
      }
      for (const item of bucket.items) {
        if (matched.has(item.rowId)) ok.add(`${item.fieldId}:${item.rowId}`);
      }
    }),
  );
  return ok;
}
