import type { CustomFieldType, CustomFieldValue, FormulaHostKind } from '@nodus/contracts';
import type { FormulaDependency } from '@nodus/formula-engine';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type {
  BindingFormulaTarget,
  BindingTargetsChangeQuery,
  BindingValuesComputation,
} from '../ports/formula-cells.port.js';
import type { FormulaEngine } from '../ports/formula-engine.port.js';
import type { FormulaRecordData } from '../ports/record-values.port.js';
import { orderBindingSlots } from './formula-binding-cycle.helper.js';
import type { FormulaCellsRepository } from './formula-cells.repository.js';
import { isSlotOverflowed } from './formula-context.helpers.js';
import {
  createFormulaCache,
  type FormulaContextCache,
  type FormulaContextService,
} from './formula-context.service.js';
import type {
  BindingFormulaEntry,
  FormulaMetaService,
  FormulaRegistrySnapshot,
} from './formula-meta.service.js';
import { sameFormulaValue, type FormulaValuesService } from './formula-values.service.js';

/** Зависимости модуля материализации формул привязки (BIZ-08). */
export interface BindingMaterializeDeps {
  repo: FormulaCellsRepository;
  meta: FormulaMetaService;
  context: FormulaContextService;
  values: FormulaValuesService;
  engine: FormulaEngine;
}

/**
 * Вычисляет и материализует значения формул привязки (`field_bindings.default_formula`)
 * для конкретного хоста в системном контексте без актора (BIZ-08).
 *
 * Возвращает только поля, чьё вычисленное значение отличается от уже сохранённого
 * в `custom_fields` хоста — это гарантирует идемпотентность и отсутствие лишних
 * перезаписей и каскадных циклов событий. Собственные `formula_cells` приоритетнее
 * формулы привязки и не перетираются.
 */
export async function computeBindingValues(
  deps: BindingMaterializeDeps,
  tx: TransactionClient,
  hostKind: FormulaHostKind,
  hostId: string,
  opts: { placeId?: string | null; cache?: FormulaContextCache } = {},
): Promise<BindingValuesComputation> {
  const { repo, meta, context, values, engine } = deps;
  const snapshot = await meta.snapshot(tx);
  if (snapshot.bindingFormulas.size === 0) return { values: {}, changedFields: [] };
  if (opts.placeId !== undefined) {
    if (!opts.placeId || (snapshot.bindingFormulas.get(opts.placeId) ?? []).length === 0) {
      return { values: {}, changedFields: [] };
    }
  }
  const cache = opts.cache ?? createFormulaCache();
  // `asHost: true` — читаем саму строку-хост для материализации её собственных формул (вкл. ограниченные реестры).
  const host = await context.record(hostKind, hostId, undefined, tx, cache, true);
  if (!host?.placeId) return { values: {}, changedFields: [] };

  const slots = snapshot.bindingFormulas.get(host.placeId) ?? [];
  if (slots.length === 0) return { values: {}, changedFields: [] };

  const own = new Set((await repo.listByHost(hostKind, hostId, tx)).map((cell) => cell.fieldId));
  const pending = slots.filter((slot) => !own.has(slot.definitionId));
  if (pending.length === 0) return { values: {}, changedFields: [] };

  const { ordered, hasInternalDeps } = orderBindingSlots(pending, snapshot, engine);
  const workingValues: Record<string, CustomFieldValue> = { ...host.values };
  const computed = new Map<string, CustomFieldValue | null>();

  const evaluatePass = async (
    passSlots: readonly BindingFormulaEntry[],
    hostDataOverride?: FormulaRecordData,
  ): Promise<void> => {
    const ctx = await context.build(
      {
        hostKind,
        hostId,
        asts: passSlots.map((slot) => slot.ast),
        snapshot,
        ...(hostDataOverride ? { hostData: hostDataOverride } : {}),
      },
      tx,
      cache,
    );
    if (!ctx) return;
    for (const slot of passSlots) {
      const definition = snapshot.byId.get(slot.definitionId);
      const slotOverflowed = ctx.overflowedSources
        ? isSlotOverflowed(engine.extractDeps(slot.ast), ctx.overflowedSources)
        : ctx.overflowed;
      let nextValue: CustomFieldValue | null = null;
      if (!slotOverflowed && definition) {
        const evaluation = engine.evaluate(slot.ast, ctx.resolver);
        if (!evaluation.error) {
          nextValue = await values.materialize(
            {
              type: definition.type as CustomFieldType,
              settings: (definition.settings ?? {}) as never,
            },
            evaluation.value,
            tx,
            cache,
          );
        }
      }
      computed.set(slot.definitionId, nextValue);
      if (nextValue !== null) workingValues[slot.definitionId] = nextValue;
      else delete workingValues[slot.definitionId];
    }
  };

  if (!hasInternalDeps) {
    await evaluatePass(ordered);
  } else {
    // Вычисляем слоты по очереди в топологическом порядке, подставляя
    // свежие значения предыдущих слотов, чтобы цепочки колонок (B = A * 2)
    // материализовались за один вызов без повторного события.
    for (const slot of ordered) {
      await evaluatePass([slot], { ...host, values: workingValues });
    }
  }

  const changedValues: Record<string, CustomFieldValue | null> = {};
  const changedFields: string[] = [];
  for (const slot of ordered) {
    if (!computed.has(slot.definitionId)) continue;
    const nextValue = computed.get(slot.definitionId) ?? null;
    const prevValue = host.values[slot.definitionId] ?? null;
    if (!sameFormulaValue(prevValue, nextValue)) {
      changedValues[slot.definitionId] = nextValue;
      changedFields.push(slot.definitionId);
    }
  }
  return { values: changedValues, changedFields };
}

/** Проверяет, затрагивает ли событие список зависимостей формулы привязки. */
function matchesChangeDeps(
  deps: readonly FormulaDependency[],
  query: BindingTargetsChangeQuery,
  byNumber: FormulaRegistrySnapshot['byNumber'],
): boolean {
  if (query.attrNumber !== undefined) {
    if (deps.some((dep) => dep.number === query.attrNumber || dep.refField === query.attrNumber)) {
      return true;
    }
  }
  if (query.registryId !== undefined) {
    for (const dep of deps) {
      if (dep.kind === 'registry_lookup' && dep.registryId === query.registryId) return true;
      // Ссылка на строку реестра через `ref_field` (`type === 'registry_row'`, `settings.registryId`).
      if (dep.refField !== undefined) {
        const refDef = byNumber.get(dep.refField);
        const refRegId = (refDef?.settings as { registryId?: unknown } | null)?.registryId;
        if (refDef?.type === 'registry_row' && refRegId === query.registryId) return true;
      }
    }
  }
  if (query.sourceKind !== undefined) {
    for (const dep of deps) {
      if (dep.kind === query.sourceKind) return true;
      if (
        query.sourceKind !== 'registry_lookup' &&
        query.sourceKind !== 'work_calendar' &&
        dep.kind === 'system'
      ) {
        return true;
      }
      if (
        query.sourceKind === 'folder' &&
        (dep.kind === 'node_tasks' || (dep.kind === 'related' && dep.selector === 'node_tasks'))
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Возвращает список целей привязки (`process_type`/`project_type`/`node_kind`/`registry_kind`),
 * у которых есть формулы привязки, затронутые данным изменением (BIZ-08).
 */
export async function findBindingTargetsForChange(
  deps: { meta: FormulaMetaService; engine: FormulaEngine },
  query: BindingTargetsChangeQuery,
  tx?: TransactionClient,
): Promise<BindingFormulaTarget[]> {
  const snapshot = await deps.meta.snapshot(tx);
  const all = snapshot.allBindingFormulas ?? [];
  if (all.length === 0) return [];

  const seen = new Set<string>();
  const targets: BindingFormulaTarget[] = [];
  for (const entry of all) {
    if (query.targetKind && entry.targetKind !== query.targetKind) continue;
    const key = `${entry.targetKind}:${entry.targetId}`;
    if (seen.has(key)) continue;

    let matched = false;
    if (query.definitionId !== undefined && entry.definitionId === query.definitionId) {
      matched = true;
    }
    if (
      !matched &&
      (query.attrNumber !== undefined ||
        query.registryId !== undefined ||
        query.sourceKind !== undefined)
    ) {
      matched = matchesChangeDeps(deps.engine.extractDeps(entry.ast), query, snapshot.byNumber);
    }
    if (matched) {
      seen.add(key);
      targets.push({ targetKind: entry.targetKind, targetId: entry.targetId });
    }
  }
  return targets;
}

/** Номера определений атрибутов типа `registry_row`, ссылающихся на конкретный реестр. */
export function registryRowAttrNumbersOf(
  snapshot: FormulaRegistrySnapshot,
  registryId: string,
): number[] {
  const numbers: number[] = [];
  for (const def of snapshot.byId.values()) {
    if (
      def.type === 'registry_row' &&
      (def.settings as { registryId?: unknown } | null)?.registryId === registryId
    ) {
      numbers.push(def.number);
    }
  }
  return numbers;
}
