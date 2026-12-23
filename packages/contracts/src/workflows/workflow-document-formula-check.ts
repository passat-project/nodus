import type { FormulaHostKind, FormulaNode } from '../custom-fields/formula.js';
import { checkFormulaShape } from '../custom-fields/formula-validation.js';
import { ui } from '../i18n/ru.js';
import { creationSlots } from './creation-form.js';
import type { ProcessCategory } from './process-type.schemas.js';
import type { WorkflowDraftDocument, WorkflowProblem } from './workflow-document.schemas.js';

/**
 * Формулы слотов в документе маршрута (#632, Р12; A8-1) — часть общей
 * проверки `checkWorkflowDocument` (одна грамматика редактора и сервера,
 * ADR-0021): `section.formulas` окна перехода и `slot.formula` формы
 * создания обязаны проходить ту же грамматику языка, что и редактор
 * (`checkFormulaShape`): лимиты глубины и размера, арность функций и
 * агрегатов, матрица источников носителя, запрет связанных записей там, где
 * записи ещё нет.
 *
 * Без этой проверки единственным фильтром была zod-схема AST (структура без
 * глубины, арности и матрицы), и обход клиента или устаревший черновик
 * публиковали формулу, которая в рантайме молча давала пустой слот или 422
 * на сохранении значения окна.
 *
 * `typeDefault` — как в редакторе: окно открывается у существующей записи,
 * поэтому related разрешён; форма создания считает ДО создания записи, где
 * related и цепочка папок недоступны. Типы значений и совместимость с типом
 * слота проверяет сервер движком (contracts не зависит от
 * `@nodus/formula-engine`) — код проблемы тот же, `formula_invalid`.
 */

/** Носитель формулы слота по категории маршрута: задача, письмо или проект (#856). */
function formulaHostOf(category: ProcessCategory): FormulaHostKind {
  if (category === 'letter') return 'letter';
  if (category === 'project') return 'project';
  return 'task';
}

export function checkFormulaSlots(
  doc: WorkflowDraftDocument,
  category: ProcessCategory,
): WorkflowProblem[] {
  const problems: WorkflowProblem[] = [];
  const hostKind = formulaHostOf(category);
  const report = (
    ast: unknown,
    typeDefault: boolean,
    refs: Partial<
      Pick<WorkflowProblem, 'transitionId' | 'actionId' | 'creationField' | 'branchId'>
    >,
    allowCurrentUser = true,
  ): void => {
    // Одна плашка на слот: первая (самая внешняя) проблема уже объясняет
    // отказ, остальные — её следствия.
    const issue = checkFormulaShape(ast, hostKind, { typeDefault, allowCurrentUser })[0];
    if (!issue) return;
    problems.push({
      code: 'formula_invalid',
      severity: 'error',
      ...refs,
      detail: ui.formulas.shapeIssues[issue.code],
    });
  };
  const windowOwners = [
    ...doc.transitions.map((t) => ({ form: t.form, ref: { transitionId: t.id } })),
    ...(doc.actions ?? []).map((a) => ({ form: a.form, ref: { actionId: a.id } })),
  ];
  for (const owner of windowOwners) {
    if (!owner.form?.enabled) continue;
    for (const section of owner.form.sections) {
      if (section.kind !== 'fields') continue;
      for (const ast of Object.values(section.formulas ?? {})) {
        report(ast, false, owner.ref);
      }
    }
  }
  for (const slot of doc.creation ? creationSlots(doc.creation) : []) {
    const ast: FormulaNode | null | undefined = slot.formula;
    if (ast === null || ast === undefined) continue;
    report(ast, true, { creationField: slot.key });
  }
  // Формула названия (#496, Р7) — та же грамматика слота формы создания.
  const titleFormula = doc.creation?.titleFormula;
  if (titleFormula !== null && titleFormula !== undefined) {
    report(titleFormula, true, { creationField: 'title' });
  }
  // Условные ветки старта маршрута (#1808 Р5): условие ветки и слоты/название своей формы.
  for (const branch of doc.startBranches ?? []) {
    report(branch.condition, true, { branchId: branch.id }, true);
    if (branch.formMode === 'custom' && branch.form) {
      for (const slot of creationSlots(branch.form)) {
        const ast: FormulaNode | null | undefined = slot.formula;
        if (ast === null || ast === undefined) continue;
        report(ast, true, { branchId: branch.id, creationField: slot.key }, true);
      }
      if (branch.form.titleFormula !== null && branch.form.titleFormula !== undefined) {
        report(
          branch.form.titleFormula,
          true,
          { branchId: branch.id, creationField: 'title' },
          true,
        );
      }
    }
  }
  return problems;
}
