import {
  FORMULA_AGGREGATE_BY_ID,
  type FormulaAggregate,
  type FormulaNode,
  type FormulaRegistryLookup,
  type FormulaValueType,
} from '@nodus/contracts';

import { formulaTypeOfField } from './infer-type.js';
import type { FormulaRegistryMeta, FormulaTypeIssue } from './types.js';

const ORDERED_TYPES = new Set<FormulaValueType>(['number', 'money', 'date', 'datetime', 'string']);

type InferChild = (
  node: FormulaNode,
  meta: FormulaRegistryMeta,
  path: string,
  issues: FormulaTypeIssue[],
) => FormulaValueType | null;

type AddIssue = (
  issues: FormulaTypeIssue[],
  code: FormulaTypeIssue['code'],
  path: string,
  message: string,
  fieldNumber?: number,
) => null;

/** Вывод типа узла агрегата по выборке связанных записей. */
export function inferAggregateNode(
  node: FormulaAggregate,
  meta: FormulaRegistryMeta,
  path: string,
  issues: FormulaTypeIssue[],
  inferChild: InferChild,
  issue: AddIssue,
): FormulaValueType | null {
  const spec = FORMULA_AGGREGATE_BY_ID.get(node.fn);
  if (!spec) {
    return issue(issues, 'type_mismatch', path, `unknown aggregate ${node.fn}`);
  }
  if (node.filter) {
    const filterType = inferChild(node.filter, meta, `${path}.filter`, issues);
    if (filterType !== null && filterType !== 'boolean') {
      issue(issues, 'type_mismatch', `${path}.filter`, 'aggregate condition must be boolean');
    }
  }
  if (node.field === undefined) return spec.result === 'field' ? null : spec.result;
  const field = meta.byNumber.get(node.field);
  if (!field) {
    issue(issues, 'attribute_deleted', path, `attribute ${node.field} is deleted`, node.field);
    return null;
  }
  const fieldType = formulaTypeOfField(field.type, field.multiple);
  switch (node.fn) {
    case 'sum':
    case 'avg':
      if (fieldType === 'money') return 'money';
      if (fieldType === 'number') return 'number';
      return issue(issues, 'type_mismatch', path, `${node.fn} works only with numbers or money`);
    case 'unique':
      if (fieldType === 'list') {
        return issue(issues, 'type_mismatch', path, 'unique works only with scalar fields');
      }
      return 'list';
    case 'every':
    case 'some':
    case 'count':
      return spec.result === 'field' ? fieldType : spec.result;
    case 'last':
      return fieldType;
    case 'min':
    case 'max':
      if (!ORDERED_TYPES.has(fieldType)) {
        return issue(issues, 'type_mismatch', path, `${node.fn} needs an ordered field`);
      }
      return fieldType;
    default:
      return null;
  }
}

/** Вывод типа узла ВПР по реестру (`registry_lookup`, #636). */
export function inferRegistryLookupNode(
  node: FormulaRegistryLookup,
  meta: FormulaRegistryMeta,
  path: string,
  issues: FormulaTypeIssue[],
  inferChild: InferChild,
  issue: AddIssue,
): FormulaValueType | null {
  inferChild(node.lookup, meta, `${path}.lookup`, issues);
  const matchField = meta.byNumber.get(node.matchAttr);
  if (!matchField) {
    issue(
      issues,
      'attribute_deleted',
      path,
      `attribute ${node.matchAttr} is deleted`,
      node.matchAttr,
    );
  } else {
    const matchType = formulaTypeOfField(matchField.type, matchField.multiple);
    if (matchType === 'list') {
      issue(issues, 'type_mismatch', path, 'registry_lookup matchAttr cannot be multi-valued');
    } else if (node.mode === 'interval' && !ORDERED_TYPES.has(matchType)) {
      issue(issues, 'type_mismatch', path, 'interval registry_lookup needs an ordered matchAttr');
    }
  }
  if (node.upperAttr !== undefined) {
    const upperField = meta.byNumber.get(node.upperAttr);
    if (!upperField) {
      issue(
        issues,
        'attribute_deleted',
        path,
        `attribute ${node.upperAttr} is deleted`,
        node.upperAttr,
      );
    } else if (node.mode === 'interval') {
      const upperType = formulaTypeOfField(upperField.type, upperField.multiple);
      if (!ORDERED_TYPES.has(upperType)) {
        issue(issues, 'type_mismatch', path, 'interval registry_lookup needs an ordered upperAttr');
      }
    }
  }
  const returnField = meta.byNumber.get(node.returnAttr);
  if (!returnField) {
    return issue(
      issues,
      'attribute_deleted',
      path,
      `attribute ${node.returnAttr} is deleted`,
      node.returnAttr,
    );
  }
  return formulaTypeOfField(returnField.type, returnField.multiple);
}
