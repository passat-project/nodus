import type { FormulaHostKind, FormulaNode } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { FormulaEngine } from '../ports/formula-engine.port.js';
import { formulaErrorCodeOf } from './formula-api.service.js';
import type { FormulaCellsRepository } from './formula-cells.repository.js';
import type { BindingFormulaEntry, FormulaRegistrySnapshot } from './formula-meta.service.js';

/**
 * Ищет цикл зависимостей среди формул одного места (включая самоссылку
 * `A -> A` и многошаговые циклы `A -> B -> ... -> A`). Возвращает цепочку ID
 * определений цикла либо `null`, если граф ацикличен (W3-03).
 */
export function findBindingFormulaCycle(
  slots: readonly Pick<BindingFormulaEntry, 'definitionId' | 'ast'>[],
  snapshot: FormulaRegistrySnapshot,
  engine: FormulaEngine,
): string[] | null {
  const byNumber = new Map<number, Pick<BindingFormulaEntry, 'definitionId' | 'ast'>>();
  for (const slot of slots) {
    const def = snapshot.byId.get(slot.definitionId);
    if (def) byNumber.set(def.number, slot);
  }
  const depsOf = new Map<string, string[]>();
  for (const slot of slots) {
    const ownDeps: string[] = [];
    for (const dep of engine.extractDeps(slot.ast)) {
      if (dep.kind === 'value' && dep.number !== undefined) {
        const provider = byNumber.get(dep.number);
        if (provider) {
          if (provider.definitionId === slot.definitionId) {
            return [slot.definitionId, slot.definitionId];
          }
          ownDeps.push(provider.definitionId);
        }
      }
    }
    depsOf.set(slot.definitionId, ownDeps);
  }
  const state = new Map<string, 'visiting' | 'visited'>();
  const stack: string[] = [];
  const dfs = (id: string): string[] | null => {
    state.set(id, 'visiting');
    stack.push(id);
    for (const nextId of depsOf.get(id) ?? []) {
      const nextState = state.get(nextId);
      if (nextState === 'visiting') {
        const start = stack.indexOf(nextId);
        return [...stack.slice(start), nextId];
      }
      if (nextState !== 'visited') {
        const hit = dfs(nextId);
        if (hit) return hit;
      }
    }
    stack.pop();
    state.set(id, 'visited');
    return null;
  };
  for (const slot of slots) {
    if (state.get(slot.definitionId) === 'visited') continue;
    const hit = dfs(slot.definitionId);
    if (hit) return hit;
  }
  return null;
}

/**
 * Топологически упорядочивает слоты формул привязки одного места (BIZ-08):
 * колонка-источник вычисляется раньше зависимой; циклические слоты исключаются (W3-03).
 */
export function orderBindingSlots(
  slots: readonly BindingFormulaEntry[],
  snapshot: FormulaRegistrySnapshot,
  engine: FormulaEngine,
): { ordered: BindingFormulaEntry[]; hasInternalDeps: boolean } {
  if (slots.length === 0) return { ordered: [], hasInternalDeps: false };
  const byNumber = new Map<number, BindingFormulaEntry>();
  for (const slot of slots) {
    const def = snapshot.byId.get(slot.definitionId);
    if (def) byNumber.set(def.number, slot);
  }
  const depsOf = new Map<string, Set<string>>();
  const cyclic = new Set<string>();
  let hasInternalDeps = false;
  for (const slot of slots) {
    const ownDeps = new Set<string>();
    for (const dep of engine.extractDeps(slot.ast)) {
      if (dep.kind === 'value' && dep.number !== undefined) {
        const provider = byNumber.get(dep.number);
        if (provider) {
          if (provider.definitionId === slot.definitionId) cyclic.add(slot.definitionId);
          else {
            ownDeps.add(provider.definitionId);
            hasInternalDeps = true;
          }
        }
      }
    }
    depsOf.set(slot.definitionId, ownDeps);
  }
  if (!hasInternalDeps) {
    return {
      ordered: slots.filter((slot) => !cyclic.has(slot.definitionId)),
      hasInternalDeps: false,
    };
  }
  const ordered: BindingFormulaEntry[] = [];
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const slotById = new Map(slots.map((slot) => [slot.definitionId, slot]));
  const visit = (slot: BindingFormulaEntry): boolean => {
    if (cyclic.has(slot.definitionId)) return true;
    if (visiting.has(slot.definitionId)) {
      cyclic.add(slot.definitionId);
      return true;
    }
    if (visited.has(slot.definitionId)) return false;
    visiting.add(slot.definitionId);
    let inCycle = false;
    for (const depId of depsOf.get(slot.definitionId) ?? []) {
      const target = slotById.get(depId);
      if (target && visit(target)) inCycle = true;
    }
    visiting.delete(slot.definitionId);
    visited.add(slot.definitionId);
    if (inCycle) {
      cyclic.add(slot.definitionId);
      return true;
    }
    ordered.push(slot);
    return false;
  };
  for (const slot of slots) visit(slot);
  return { ordered, hasInternalDeps };
}

/** Запрещает цикл между сохраняемой ячейкой-формулой и формулами места (`defaultFormula`, W3-03). */
export async function assertNoCellBindingCycle(
  repo: Pick<FormulaCellsRepository, 'listByHost'>,
  engine: FormulaEngine,
  snapshot: FormulaRegistrySnapshot,
  tx: TransactionClient,
  args: {
    hostKind: FormulaHostKind;
    hostId: string;
    fieldId: string;
    ast: FormulaNode;
    placeId: string | null;
  },
): Promise<void> {
  const placeSlots = args.placeId ? (snapshot.bindingFormulas.get(args.placeId) ?? []) : [];
  if (placeSlots.length === 0) return;
  const ownCells =
    typeof repo.listByHost === 'function'
      ? await repo.listByHost(args.hostKind, args.hostId, tx)
      : [];
  const merged = new Map<string, { definitionId: string; ast: FormulaNode }>();
  for (const slot of placeSlots) {
    merged.set(slot.definitionId, { definitionId: slot.definitionId, ast: slot.ast });
  }
  for (const cell of ownCells) {
    merged.set(cell.fieldId, { definitionId: cell.fieldId, ast: cell.ast as FormulaNode });
  }
  merged.set(args.fieldId, { definitionId: args.fieldId, ast: args.ast });
  const cycle = findBindingFormulaCycle([...merged.values()], snapshot, engine);
  if (cycle) {
    throw new DomainException(
      formulaErrorCodeOf('cycle'),
      'Formula cycle detected with place binding formula',
      { fieldId: args.fieldId, cycle },
      422,
    );
  }
}
