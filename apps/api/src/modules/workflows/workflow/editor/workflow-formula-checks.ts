import type {
  CustomFieldDefinition,
  FormulaHostKind,
  FormulaNode,
  ProcessCategory,
  WorkflowDraftDocument,
  WorkflowProblem,
} from '@nodus/contracts';
import { creationSlots, slotLabel, ui } from '@nodus/contracts';

import {
  checkSingleSlotFormula,
  CREATION_SLOT_TYPES,
  registryMetaOf,
  slotFieldMultiple,
  slotFieldType,
  WINDOW_SLOT_TYPES,
  windowSlotLabel,
  type FormulaProblemRefs,
  type FormulaSlotTarget,
} from './workflow-formula-checks.helper.js';

/**
 * Семантическая проверка формул слотов на публикации маршрута (#632, Р12;
 * A8-1). Общая грамматика (`checkWorkflowDocument` → `checkFormulaShape`)
 * ловит форму AST, но типы значений и совместимость результата с типом слота
 * выводит движок — он живёт в `@nodus/formula-engine`, который зависит от
 * contracts, а не наоборот. Поэтому серверная половина проверки здесь:
 * `validateFormula` = форма + `inferType` + матрица `FORMULA_FIELD_TYPE_COMPAT`.
 */

/** Есть ли в документе формулы слотов, веток старта или названия: без них реестр не читается. */
export function hasSlotFormulas(doc: WorkflowDraftDocument): boolean {
  if ((doc.startBranches?.length ?? 0) > 0) return true;
  if (doc.creation?.titleFormula) return true;
  for (const t of doc.transitions) {
    if (!t.form?.enabled) continue;
    const withFormulas = t.form.sections.some(
      (section) => section.kind === 'fields' && Object.keys(section.formulas ?? {}).length > 0,
    );
    if (withFormulas) return true;
  }
  return (doc.creation ? creationSlots(doc.creation) : []).some(
    (slot) => slot.formula !== null && slot.formula !== undefined,
  );
}

export interface WorkflowFormulaFacts {
  category: ProcessCategory;
  /** Реестр атрибутов: номер → тип (тайпинг) и имя (сообщение о проблеме). */
  definitions: readonly CustomFieldDefinition[];
}

/**
 * Проверка формул слотов движком: для каждой формулы окна и формы создания —
 * тип результата и совместимость с типом поля. Возвращает проблемы
 * публикации (код `formula_invalid`).
 */
export function checkWorkflowFormulas(
  doc: WorkflowDraftDocument,
  facts: WorkflowFormulaFacts,
): WorkflowProblem[] {
  const problems: WorkflowProblem[] = [];
  const { definitions } = facts;
  const hostKind: FormulaHostKind =
    facts.category === 'letter' ? 'letter' : facts.category === 'project' ? 'project' : 'task';
  const meta = registryMetaOf(definitions);
  const check = (ast: FormulaNode, target: FormulaSlotTarget, refs: FormulaProblemRefs): void =>
    checkSingleSlotFormula(problems, hostKind, meta, ast, target, refs);

  for (const t of doc.transitions) {
    if (!t.form?.enabled) continue;
    for (const section of t.form.sections) {
      if (section.kind !== 'fields') continue;
      for (const [key, ast] of Object.entries(section.formulas ?? {})) {
        // Окно открывается у существующей записи: related и current_user разрешены.
        check(
          ast,
          {
            label: windowSlotLabel(key, definitions),
            type: slotFieldType(key, definitions, WINDOW_SLOT_TYPES),
            multiple: slotFieldMultiple(key, definitions),
            typeDefault: false,
            allowCurrentUser: true,
          },
          { transitionId: t.id },
        );
      }
    }
  }
  for (const slot of doc.creation ? creationSlots(doc.creation) : []) {
    const ast = slot.formula;
    if (ast === null || ast === undefined) continue;
    // Запись ещё не создана: related и цепочка папок недоступны, current_user разрешён.
    check(
      ast,
      {
        label: slotLabel(slot, { definitions }),
        type: slotFieldType(slot.key, definitions, CREATION_SLOT_TYPES),
        multiple: slotFieldMultiple(slot.key, definitions, true),
        typeDefault: true,
        allowCurrentUser: true,
      },
      { creationField: slot.key },
    );
  }
  // Формула скрытого названия основной формы: предупреждение для совместимости со старыми маршрутами (#1808 Р5).
  if (doc.creation?.titleFormula) {
    check(
      doc.creation.titleFormula,
      {
        label: ui.automation.creation.title,
        type: 'text',
        typeDefault: true,
        allowCurrentUser: true,
        severity: 'warning',
      },
      { creationField: 'title' },
    );
  }
  // Условные ветки старта маршрута (#1808 Р5): условие `bool` + слоты и `titleFormula` custom-форм.
  for (const branch of doc.startBranches ?? []) {
    check(
      branch.condition,
      {
        label: branch.name || ui.automation.panel.kindStartBranch,
        type: 'bool',
        typeDefault: true,
        allowCurrentUser: true,
      },
      { branchId: branch.id },
    );
    if (branch.formMode === 'custom' && branch.form) {
      for (const slot of creationSlots(branch.form)) {
        if (!slot.formula) continue;
        check(
          slot.formula,
          {
            label: slotLabel(slot, { definitions }),
            type: slotFieldType(slot.key, definitions, CREATION_SLOT_TYPES),
            multiple: slotFieldMultiple(slot.key, definitions, true),
            typeDefault: true,
            allowCurrentUser: true,
          },
          { branchId: branch.id, creationField: slot.key },
        );
      }
      if (branch.form.titleFormula) {
        check(
          branch.form.titleFormula,
          {
            label: ui.automation.creation.title,
            type: 'text',
            typeDefault: true,
            allowCurrentUser: true,
            severity: 'warning',
          },
          { branchId: branch.id, creationField: 'title' },
        );
      }
    }
  }
  // Формулы-условия и проверки общей выборки (#635): кнопки и действия интерактивны (`allowCurrentUser: true`).
  for (const t of doc.transitions) {
    checkButtonConditionsAndValidators(check, t.name, t.rules, { transitionId: t.id });
  }
  for (const a of doc.actions ?? []) {
    checkButtonConditionsAndValidators(check, a.name, a.rules, { actionId: a.id });
  }
  // Правила процесса (#448): фоновый контекст — `current_user` запрещён (`allowCurrentUser: false`, #1808 Р2).
  for (const rule of doc.rules ?? []) {
    for (const condition of rule.conditions) {
      if (condition.kind !== 'formula') continue;
      check(
        condition.formula,
        { label: rule.name, type: 'bool', typeDefault: false, allowCurrentUser: false },
        { ruleId: rule.id },
      );
    }
  }
  return problems;
}

/** Проверяет формулы в условиях видимости и валидаторах перехода или действия (#635). */
function checkButtonConditionsAndValidators(
  check: (ast: FormulaNode, target: FormulaSlotTarget, refs: FormulaProblemRefs) => void,
  buttonName: string,
  rules: WorkflowDraftDocument['transitions'][number]['rules'],
  refs: FormulaProblemRefs,
): void {
  for (const condition of rules.conditions) {
    if (condition.kind !== 'formula') continue;
    check(
      condition.formula,
      {
        label: buttonName,
        type: 'bool',
        typeDefault: false,
        allowCurrentUser: true,
        dedupShape: false,
      },
      refs,
    );
  }
  for (const validator of rules.validators) {
    if (validator.kind !== 'formula') continue;
    check(
      validator.formula,
      {
        label: validator.title,
        type: 'bool',
        typeDefault: false,
        allowCurrentUser: true,
        dedupShape: false,
      },
      refs,
    );
  }
}
