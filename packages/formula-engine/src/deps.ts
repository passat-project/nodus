import type { FormulaNode, FormulaSource } from '@nodus/contracts';

import type { FormulaDependency } from './types.js';

function sourceDep(source: FormulaSource, number: number): FormulaDependency | null {
  switch (source.kind) {
    case 'self':
      return { kind: 'value', number };
    case 'parent_task':
      return { kind: 'parent', number };
    case 'project':
      return { kind: 'project', number };
    case 'company':
      return { kind: 'company', number };
    case 'ref_field':
      return { kind: 'ref', refField: source.field, number };
    case 'folder_nearest':
      return { kind: 'folder', kindId: source.kindId, number };
    case 'current_user':
      return { kind: 'current_user', number };
    case 'record_user':
      return { kind: 'record_user', userRole: source.role, number };
    case 'folder_chain':
    case 'related':
      // Многозначные источники допустимы только в агрегате (checkFormulaShape).
      return null;
  }
}

/**
 * Зависимости формулы (Р4): что должно измениться, чтобы ячейку пересчитали.
 * Чистые дескрипторы без id записей — API превращает их в ключи
 * `formula_deps.dep_key` в контексте конкретного хоста (там же, где известны
 * проект/родитель/цель ссылки). Дедупликация по смыслу.
 */
export function extractDeps(ast: FormulaNode): FormulaDependency[] {
  const deps: FormulaDependency[] = [];
  const seen = new Set<string>();
  const add = (dep: FormulaDependency | null): void => {
    if (!dep) return;
    const key = JSON.stringify(dep);
    if (seen.has(key)) return;
    seen.add(key);
    deps.push(dep);
  };
  const visit = (node: FormulaNode, inFilter = false): void => {
    switch (node.kind) {
      case 'literal':
        return;
      case 'field':
        // `self` внутри фильтра агрегата — поле ЗАПИСИ ВЫБОРКИ, а не хоста
        // (evaluate читает его у каждого члена): отдельный вид зависимости.
        if (inFilter && node.source.kind === 'self') {
          add({ kind: 'selection', number: node.number });
        } else {
          add(sourceDep(node.source, node.number));
        }
        return;
      case 'system':
        if (node.source.kind === 'current_user') {
          add({ kind: 'current_user' });
        } else if (node.source.kind === 'record_user') {
          add({ kind: 'record_user', userRole: node.source.role });
        } else {
          add({
            kind: 'system',
            ...(inFilter && node.source.kind === 'self' ? { selection: true } : {}),
            ...(node.source.kind === 'ref_field' ? { refField: node.source.field } : {}),
          });
        }
        return;
      case 'op':
        node.args.forEach((arg) => visit(arg, inFilter));
        return;
      case 'call':
        if (node.fn === 'is_day_off') add({ kind: 'work_calendar' });
        node.args.forEach((arg) => visit(arg, inFilter));
        return;
      case 'aggregate': {
        if (node.from.kind === 'folder_chain') {
          add({
            kind: 'folder',
            kindId: node.from.kindId,
            ...(node.field ? { number: node.field } : {}),
          });
        } else {
          const selector = node.from.selector;
          add({
            kind: selector.kind === 'node_tasks' ? 'node_tasks' : 'related',
            selector: selector.kind,
            ...(selector.kind === 'relations'
              ? { relation: selector.relation, direction: selector.direction }
              : {}),
            ...(node.field ? { number: node.field } : {}),
          });
        }
        if (node.filter) visit(node.filter, true);
        return;
      }
      case 'registry_lookup': {
        // Регистрируем зависимости по всем колонкам ВПР (возвращаемая, ключ поиска, верхняя граница),
        // чтобы удаление любого атрибута инвалидировало формулу и отражалось в usage (#636).
        const scope = node.scope ?? 'all';
        const attrs = new Set<number>([node.returnAttr, node.matchAttr]);
        if (node.upperAttr !== undefined) attrs.add(node.upperAttr);
        for (const num of attrs) {
          add({
            kind: 'registry_lookup',
            registryId: node.registryId,
            registryScope: scope,
            number: num,
          });
        }
        visit(node.lookup, inFilter);
        return;
      }
    }
  };
  visit(ast);
  return deps;
}
