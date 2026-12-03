import { customFieldIdOfKey } from '../custom-fields/custom-field-key.js';
import type { CustomFieldDefinition } from '../custom-fields/custom-field.schemas.js';
import type { FormulaHostKind } from '../custom-fields/formula.js';
import type { WorkflowCheckOptions } from './workflow-document-check.js';
import type { WorkflowProblem } from './workflow-document.schemas.js';

/** Минимум контекста для проверки шагов работы с реестрами (#636). */
export interface RegistryStepCheckDeps {
  opts: WorkflowCheckOptions;
  definitionsById: ReadonlyMap<string, Pick<CustomFieldDefinition, 'id' | 'type' | 'settings'>>;
  push: (code: WorkflowProblem['code'], path: string) => void;
  checkFormula: (ast: unknown, host: FormulaHostKind, path: string) => void;
}

/**
 * Проверяет поле-ссылку (`saveToField` / `refField`) шагов реестра: атрибут
 * обязан существовать, быть типа `registry_row` и указывать на тот же целевой реестр (#636).
 */
export function checkRegistryLinkField(
  field: string,
  registryId: string,
  path: string,
  deps: RegistryStepCheckDeps,
): void {
  const id = customFieldIdOfKey(field);
  if (id === null) {
    deps.push('step_field_unsupported', path);
    return;
  }
  if (deps.opts.customFields && !deps.opts.customFields.active.has(id)) {
    deps.push('custom_field_unknown', path);
    return;
  }
  if (deps.definitionsById.size === 0) return;
  const def = deps.definitionsById.get(id);
  if (!def) {
    deps.push('custom_field_unknown', path);
    return;
  }
  if (def.type !== 'registry_row' || (registryId && def.settings.registryId !== registryId)) {
    deps.push('step_field_unsupported', path);
  }
}

/** Проверяет колонки и формулы условий `where` шагов `update/delete_registry_row`. */
export function checkRegistryWhere(
  where: readonly { field: string; value?: { kind: string; formula?: unknown } }[],
  host: FormulaHostKind,
  path: string,
  deps: RegistryStepCheckDeps,
): void {
  for (const filter of where) {
    const id = customFieldIdOfKey(filter.field);
    if (id === null) {
      deps.push('step_field_unsupported', path);
    } else if (
      (deps.opts.customFields && !deps.opts.customFields.active.has(id)) ||
      (deps.definitionsById.size > 0 && !deps.definitionsById.has(id))
    ) {
      deps.push('custom_field_unknown', path);
    }
    if (filter.value?.kind === 'formula') {
      deps.checkFormula(filter.value.formula, host, path);
    }
  }
}
