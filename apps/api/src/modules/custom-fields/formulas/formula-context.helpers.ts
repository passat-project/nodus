import type { CustomFieldValues } from '@nodus/contracts';
import type { FormulaValue } from '@nodus/formula-engine';
import type { FormulaDependency } from '@nodus/formula-engine';

import type { FormulaRegistrySnapshot } from './formula-meta.service.js';

/** Что из окружения нужно формуле (по зависимостям AST). */
export interface NeededSources {
  project: boolean;
  parent: boolean;
  folders: boolean;
  nodeTasks: boolean;
  subtasks: boolean;
  relations: boolean;
  company: boolean;
  refs: boolean;
}

export { resolveRefSource } from './formula-ref.js';

export function neededSources(deps: readonly FormulaDependency[]): NeededSources {
  const needed: NeededSources = {
    project: false,
    parent: false,
    folders: false,
    nodeTasks: false,
    subtasks: false,
    relations: false,
    company: false,
    refs: false,
  };
  for (const dep of deps) {
    switch (dep.kind) {
      case 'project':
        needed.project = true;
        break;
      case 'parent':
        needed.parent = true;
        break;
      case 'folder':
        needed.folders = true;
        break;
      case 'node_tasks':
        needed.nodeTasks = true;
        break;
      case 'related':
        if (dep.selector === 'subtasks') needed.subtasks = true;
        else if (dep.selector === 'relations') needed.relations = true;
        else needed.nodeTasks = true;
        break;
      case 'company':
        needed.company = true;
        break;
      case 'ref':
        needed.refs = true;
        break;
      case 'system':
        // Системное поле может стоять на любом источнике (родитель, папка,
        // проект, ссылка): грузим все — дешевле, чем неверный null.
        needed.parent = true;
        needed.project = true;
        needed.folders = true;
        needed.refs = true;
        break;
      default:
        break;
    }
  }
  return needed;
}

/** Глобальные переменные компании (Р7): значения всех isCompany-атрибутов. */
export function companyRecord(snapshot: FormulaRegistrySnapshot): {
  values: CustomFieldValues;
  system: Record<string, FormulaValue | undefined>;
} {
  const values: CustomFieldValues = {};
  for (const row of snapshot.byId.values()) {
    if (!row.isCompany || row.companyValue === null || row.companyValue === undefined) continue;
    values[row.id] = row.companyValue.value as CustomFieldValues[string];
  }
  return { values, system: {} };
}

/**
 * Проверяет, относится ли переполнение лимита выборки (`selection_limit`) именно
 * к данному слоту формулы (BIZ-12): одно переполнение ВПР или подзадач не должно
 * ронять остальные независимые формульные колонки той же карточки.
 */
export function isSlotOverflowed(
  deps: readonly FormulaDependency[],
  overflowedSources: ReadonlySet<string>,
): boolean {
  if (overflowedSources.size === 0) return false;
  for (const dep of deps) {
    if (dep.kind === 'node_tasks' || (dep.kind === 'related' && dep.selector === 'node_tasks')) {
      if (overflowedSources.has('node_tasks')) return true;
    } else if (dep.kind === 'related' && dep.selector === 'subtasks') {
      if (overflowedSources.has('subtasks')) return true;
    } else if (
      dep.kind === 'related' &&
      dep.selector === 'relations' &&
      dep.relation &&
      dep.direction
    ) {
      if (overflowedSources.has(`relations:${dep.relation}:${dep.direction}`)) return true;
    } else if (dep.kind === 'registry_lookup' && dep.registryId) {
      const scope = dep.registryScope ?? 'all';
      if (overflowedSources.has(`registry_lookup:${dep.registryId}:${scope}`)) return true;
    }
  }
  return false;
}
