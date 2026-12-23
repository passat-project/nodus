import type {
  CustomFieldDefinition,
  CustomFieldType,
  FormulaHostKind,
  FormulaNode,
  FormulaValidationIssue,
} from '@nodus/contracts';
import {
  filterWithLayoutFallback,
  isEmployeeOnlyCard,
  isMultipleCustomField,
} from '@nodus/contracts';
import { validateFormula, type FormulaFieldMeta } from '@nodus/formula-engine';

import { wordBeforeCaret } from './formula-dom.js';
import type { SourceLeaf } from './formula-sources.js';
import {
  nextChipKey,
  type FormulaChip,
  type FormulaFieldChip,
  type FormulaSystemChip,
} from './formula-text.js';

/**
 * Чистые вспомогательные функции для хука редактора формулы типа/вида (#632, #1808):
 * валидация AST относительно метаданных реестра, построение чипа из листа палитры
 * и расчёт списка автодополнения по слову перед курсором.
 */

/** Валидирует AST формулы типа/вида и возвращает только блокирующие ошибки. */
export function validateTypeFormulaAst({
  ast,
  definitions,
  hostKind,
  targetType,
  targetMultiple,
  targetFieldNumber,
  allowRelated,
  allowCurrentUser,
}: {
  ast: FormulaNode | null;
  definitions: readonly CustomFieldDefinition[] | undefined;
  hostKind: FormulaHostKind;
  targetType: CustomFieldType;
  targetMultiple: boolean;
  targetFieldNumber?: number;
  allowRelated: boolean;
  allowCurrentUser: boolean;
}): FormulaValidationIssue[] {
  if (!ast) return [];
  const meta = {
    byNumber: new Map<number, FormulaFieldMeta>(
      (definitions ?? []).map((entry) => [
        entry.number,
        {
          number: entry.number,
          type: entry.type,
          ...(isMultipleCustomField(entry) ? { multiple: true } : {}),
          ...(entry.bindings.employeeCard ? { employeeCard: true } : {}),
          ...(isEmployeeOnlyCard(entry) ? { employeeOnly: true } : {}),
          dictionaryId: entry.settings.dictionaryId ?? null,
        },
      ]),
    ),
  };
  const result = validateFormula(ast, {
    hostKind,
    meta,
    targetFieldType: targetType,
    ...(targetFieldNumber !== undefined ? { targetFieldNumber } : {}),
    ...(targetMultiple ? { targetFieldMultiple: true } : {}),
    typeDefault: !allowRelated,
    allowCurrentUser,
  });
  return result.issues.filter((issue) => issue.blocking);
}

/** Преобразует выбранный лист дерева источников в чип формулы (системный или атрибутивный). */
export function sourceLeafToChip(leaf: SourceLeaf): FormulaChip | null {
  if (leaf.system) {
    const chip: FormulaSystemChip = {
      type: 'system',
      key: nextChipKey(),
      entity: leaf.system.entity,
      fieldKey: leaf.system.key,
      source: leaf.source,
    };
    return chip;
  }
  if (!leaf.definition) return null;
  const chip: FormulaFieldChip = {
    type: 'field',
    key: nextChipKey(),
    number: leaf.definition.number,
    name: leaf.definition.name,
    source: leaf.source,
  };
  return chip;
}

/** Подбирает до 8 собственных атрибутов по слову перед кареткой с fallback по раскладке (#1807). */
export function findTypeFormulaAutocomplete(
  root: HTMLDivElement | null,
  ownDefinitions: readonly CustomFieldDefinition[],
): { open: boolean; word: string; items: CustomFieldDefinition[] } {
  if (!root) return { open: false, word: '', items: [] };
  const word = wordBeforeCaret(root);
  if (word.length < 1) {
    return { open: false, word: '', items: [] };
  }
  const items = filterWithLayoutFallback(ownDefinitions, word, (entry, query) =>
    entry.name.toLowerCase().includes(query),
  ).slice(0, 8);
  return { open: items.length > 0, word, items };
}
