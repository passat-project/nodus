import { customFieldIdOfKey, type WorkflowStep } from '@nodus/contracts';

import { DomainException } from '../errors/domain-exception.js';

/** Максимальная глубина обхода JSON/AST формул: с запасом выше вложенности документа; при превышении — fail-closed. */
const MAX_AST_DEPTH = 128;

/**
 * Рекурсивно собирает все `registryId` из узлов `registry_lookup` (ВПР) в произвольном
 * фрагменте документа маршрута, действий, показателей или формул привязок (#636, #856).
 */
export function collectFormulaRegistryLookupIds(node: unknown, out: Set<string>, depth = 0): void {
  if (depth > MAX_AST_DEPTH) {
    throw DomainException.forbidden('Formula nesting depth exceeds security inspection limit');
  }
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectFormulaRegistryLookupIds(item, out, depth + 1);
    return;
  }
  const obj = node as Record<string, unknown>;
  if (obj.kind === 'registry_lookup' && typeof obj.registryId === 'string') {
    out.add(obj.registryId);
  }
  for (const val of Object.values(obj)) {
    collectFormulaRegistryLookupIds(val, out, depth + 1);
  }
}

/**
 * Рекурсивно собирает числовые номера атрибутов из Formula AST узлов
 * `source: { kind: 'ref_field', field: <number> }` для контроля ссылок на
 * закрытые реестры (тип атрибута `registry_row`, #636, #856).
 */
export function collectFormulaRefFieldNumbers(node: unknown, out: Set<number>, depth = 0): void {
  if (depth > MAX_AST_DEPTH) {
    throw DomainException.forbidden('Formula nesting depth exceeds security inspection limit');
  }
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectFormulaRefFieldNumbers(item, out, depth + 1);
    return;
  }
  const obj = node as Record<string, unknown>;
  if (obj.kind === 'ref_field' && typeof obj.field === 'number') {
    out.add(obj.field);
  }
  for (const val of Object.values(obj)) {
    collectFormulaRefFieldNumbers(val, out, depth + 1);
  }
}

/** Собирает идентификаторы показателей `ind.<uuid>` из массива предикатов `where`. */
export function collectWhereIndicatorIds(where: unknown, out: Set<string>): void {
  if (!Array.isArray(where)) return;
  for (const pred of where) {
    if (!pred || typeof pred !== 'object') continue;
    const field = (pred as { field?: unknown }).field;
    if (typeof field === 'string' && field.startsWith('ind.')) {
      out.add(field.slice(4));
    }
  }
}

/** Извлекает UUID пользовательского поля из `subject: { kind: 'ref_field', field }`. */
export function refFieldIdOfSubject(subject: unknown): string | null {
  if (!subject || typeof subject !== 'object') return null;
  const s = subject as { kind?: unknown; field?: unknown };
  if (s.kind !== 'ref_field' || typeof s.field !== 'string') return null;
  return customFieldIdOfKey(s.field);
}

/**
 * Проверяет, содержит ли список шагов мутацию чужой записи по `target.subject.kind === 'ref_field'`
 * (выход за пределы самого проекта и его собственных папок — требует `workflow.manage`, #856).
 */
export function stepsMutateExternalRefField(steps: readonly WorkflowStep[] | undefined): boolean {
  for (const step of steps ?? []) {
    if (step.kind === 'for_each') {
      if (step.target.subject.kind === 'ref_field') return true;
      if (stepsMutateExternalRefField(step.steps)) return true;
    } else if (
      (step.kind === 'set_fields' ||
        step.kind === 'transition' ||
        step.kind === 'set_participants' ||
        step.kind === 'link_records') &&
      step.target.subject.kind === 'ref_field'
    ) {
      return true;
    }
  }
  return false;
}
