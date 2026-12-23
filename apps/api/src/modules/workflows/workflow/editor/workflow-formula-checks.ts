import type {
  CustomFieldDefinition,
  CustomFieldType,
  FormulaHostKind,
  FormulaNode,
  ProcessCategory,
  TaskCreationSystemKey,
  TransitionWindowField,
  WorkflowDraftDocument,
  WorkflowProblem,
} from '@nodus/contracts';
import {
  checkFormulaShape,
  customFieldIdOfKey,
  isEmployeeOnlyCard,
  slotLabel,
  ui,
  creationSlots,
} from '@nodus/contracts';
import {
  validateFormula,
  type FormulaFieldMeta,
  type FormulaRegistryMeta,
} from '@nodus/formula-engine';

/**
 * Семантическая проверка формул слотов на публикации маршрута (#632, Р12;
 * A8-1). Общая грамматика (`checkWorkflowDocument` → `checkFormulaShape`)
 * ловит форму AST, но типы значений и совместимость результата с типом слота
 * выводит движок — он живёт в `@nodus/formula-engine`, который зависит от
 * contracts, а не наоборот. Поэтому серверная половина проверки здесь:
 * `validateFormula` = форма + `inferType` + матрица `FORMULA_FIELD_TYPE_COMPAT`.
 *
 * Без неё через обход клиента или устаревший черновик публиковалась формула,
 * дающая в рантайме пустой слот (не тот тип значения) или 422 на сохранении
 * значения окна. Движок берётся напрямую (чистая функция, без состояния):
 * `checkDocumentForPublish` — тоже чистая функция без DI, порт `FORMULA_ENGINE`
 * остаётся фасадом для Nest-сервисов.
 *
 * Типы системных полей слотов — зеркало редактора: форма создания
 * (`creation-slot-section.tsx`) и окно перехода (`window-field-formulas.tsx`).
 * Единый источник появится, когда эти панели получат общий модуль (сейчас
 * правки веба вне пакета) — расхождение здесь даёт ложный отказ публикации.
 */

/** Тип стандартного поля окна перехода — результат формулы обязан подходить. */
const WINDOW_SLOT_TYPES: Readonly<Partial<Record<TransitionWindowField, CustomFieldType>>> = {
  description: 'long_text',
  deadline: 'datetime',
  assignee: 'user',
  plannedMinutes: 'number',
  endDate: 'date',
};

/** Тип стандартного поля формы создания (#432, Р2, #1748). */
const CREATION_SLOT_TYPES: Readonly<Partial<Record<TaskCreationSystemKey, CustomFieldType>>> = {
  description: 'long_text',
  deadline: 'datetime',
  assignee: 'user',
  coexecutors: 'user',
  observers: 'user',
  priority: 'enum',
  project: 'project',
};

/** Множественные системные слоты формы создания (#1748). */
const CREATION_MULTI_SLOTS = new Set<string>(['coexecutors', 'observers']);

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

interface SlotTarget {
  /** Подпись слота для сообщения — человек ищет проблему по названию поля. */
  label: string;
  /** Тип слота; null — не выводится (удалённый атрибут уже отмечен отдельно). */
  type: CustomFieldType | null;
  /** Множественный ли слот (#1748). */
  multiple?: boolean;
  /** Формула типа/вида: без related и цепочки папок (у создания записи нет). */
  typeDefault: boolean;
  /** Разрешён ли источник `current_user` (true для окон/форм/веток/кнопок, false для правил, #1808). */
  allowCurrentUser: boolean;
  /** Уровень проблемы (`warning` для `titleFormula` обратной совместимости, #1808 Р5). */
  severity?: 'error' | 'warning';
  /** Пропускать ошибки, уже пойманные `checkFormulaShape` в общей грамматике (`checkFormulaSlots`/`checkRuleProblems`),
   *  чтобы не дублировать одну и ту же плашку проблемы (#632, #1808). */
  dedupShape?: boolean;
}

/**
 * Проверка формул слотов движком: для каждой формулы окна и формы создания —
 * тип результата и совместимость с типом поля. Возвращает проблемы
 * публикации (код `formula_invalid`); структурные отказы уже показаны общей
 * грамматикой, поэтому здесь только типовые — иначе одна формула давала бы
 * две плашки в списке проблем.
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

  const check = (
    ast: FormulaNode,
    target: SlotTarget,
    refs: Pick<
      WorkflowProblem,
      'transitionId' | 'actionId' | 'creationField' | 'ruleId' | 'branchId'
    >,
  ): void => {
    const shapeIssues =
      target.dedupShape === false
        ? []
        : checkFormulaShape(ast, hostKind, {
            typeDefault: target.typeDefault,
            allowCurrentUser: target.allowCurrentUser,
          });
    const validation = validateFormula(ast, {
      hostKind,
      meta,
      typeDefault: target.typeDefault,
      allowCurrentUser: target.allowCurrentUser,
      ...(target.type ? { targetFieldType: target.type } : {}),
      ...(target.multiple ? { targetFieldMultiple: true } : {}),
    });
    // Ошибки формы AST и матрицы источников, уже показанные общей грамматикой, пропускаем;
    // семантические отказы от `meta` (`type_mismatch`, `source_forbidden` для `employeeOnly`/не-`employeeCard`/multiple `ref_field`)
    // и не проверенные грамматикой условия кнопок репортим здесь (#632, #1808).
    const extra = validation.issues.slice(shapeIssues.length);
    const semantic = extra.find(
      (issue) =>
        issue.blocking && (issue.code === 'type_mismatch' || issue.code === 'source_forbidden'),
    );
    if (!semantic) return;
    problems.push({
      code: 'formula_invalid',
      severity: target.severity ?? 'error',
      ...refs,
      detail: detailOf(target, semantic.code),
    });
  };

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
  // Формулы-условия и проверки общей выборки (#635): кнопки и действия интерактивны (`allowCurrentUser: true`);
  // общая грамматика `checkConditionRules` их через `checkFormulaShape` не прогоняет (`dedupShape: false`).
  for (const t of doc.transitions) {
    for (const condition of t.rules.conditions) {
      if (condition.kind !== 'formula') continue;
      check(
        condition.formula,
        {
          label: t.name,
          type: 'bool',
          typeDefault: false,
          allowCurrentUser: true,
          dedupShape: false,
        },
        { transitionId: t.id },
      );
    }
    for (const validator of t.rules.validators) {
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
        { transitionId: t.id },
      );
    }
  }
  for (const a of doc.actions ?? []) {
    for (const condition of a.rules.conditions) {
      if (condition.kind !== 'formula') continue;
      check(
        condition.formula,
        {
          label: a.name,
          type: 'bool',
          typeDefault: false,
          allowCurrentUser: true,
          dedupShape: false,
        },
        { actionId: a.id },
      );
    }
    for (const validator of a.rules.validators) {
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
        { actionId: a.id },
      );
    }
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

/** Подпись поля окна: имя атрибута или стандартное название поля карточки. */
function windowSlotLabel(key: string, definitions: readonly CustomFieldDefinition[]): string {
  const id = customFieldIdOfKey(key);
  if (id !== null) {
    return definitions.find((definition) => definition.id === id)?.name ?? key;
  }
  return ui.automation.requirableFields[key as TransitionWindowField] ?? key;
}

/** Тип поля слота: атрибут — тип определения, системное поле — таблица. */
function slotFieldType(
  key: string,
  definitions: readonly CustomFieldDefinition[],
  systemTypes: Readonly<Partial<Record<string, CustomFieldType>>>,
): CustomFieldType | null {
  const id = customFieldIdOfKey(key);
  if (id !== null) return definitions.find((definition) => definition.id === id)?.type ?? null;
  return systemTypes[key] ?? null;
}

/** Множественный ли слот: атрибут (`settings.multiple`) или `coexecutors`/`observers` (#1748). */
function slotFieldMultiple(
  key: string,
  definitions: readonly CustomFieldDefinition[],
  isCreation = false,
): boolean {
  const id = customFieldIdOfKey(key);
  if (id !== null) {
    return definitions.find((definition) => definition.id === id)?.settings.multiple === true;
  }
  return isCreation && CREATION_MULTI_SLOTS.has(key);
}

/** Мета реестра для тайпинга: номер → тип, справочник, множественность и флаги сотрудника (#1808). */
function registryMetaOf(definitions: readonly CustomFieldDefinition[]): FormulaRegistryMeta {
  const byNumber = new Map<number, FormulaFieldMeta>();
  for (const definition of definitions) {
    const employeeCard = definition.bindings.employeeCard === true;
    const employeeOnly = isEmployeeOnlyCard(definition);
    byNumber.set(definition.number, {
      number: definition.number,
      type: definition.type,
      dictionaryId: definition.dictionary?.id ?? definition.settings.dictionaryId ?? null,
      ...(definition.settings.multiple ? { multiple: true } : {}),
      ...(employeeCard ? { employeeCard: true } : {}),
      ...(employeeOnly ? { employeeOnly: true } : {}),
    });
  }
  return { byNumber };
}

/** Деталь проблемы: слот и причина — тип значения или запрещённый источник (#632, #1808). */
function detailOf(target: SlotTarget, code: string): string {
  if (code === 'source_forbidden') {
    return `«${target.label}»: ${ui.formulas.shapeIssues.source_forbidden}`;
  }
  const type = target.type ? ` — ${ui.customFields.types[target.type]}` : '';
  return `«${target.label}»: ${ui.formulas.errors.type_mismatch}${type}`;
}
