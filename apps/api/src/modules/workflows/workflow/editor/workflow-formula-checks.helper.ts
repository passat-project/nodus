import type {
  CustomFieldDefinition,
  CustomFieldType,
  FormulaHostKind,
  FormulaNode,
  TaskCreationSystemKey,
  TransitionWindowField,
  WorkflowProblem,
} from '@nodus/contracts';
import { checkFormulaShape, customFieldIdOfKey, isEmployeeOnlyCard, ui } from '@nodus/contracts';
import {
  validateFormula,
  type FormulaFieldMeta,
  type FormulaRegistryMeta,
} from '@nodus/formula-engine';

/** Вспомогательные функции и таблицы типов слотов для проверки формул маршрута (#632, #1808). */

/** Тип стандартного поля окна перехода — результат формулы обязан подходить. */
export const WINDOW_SLOT_TYPES: Readonly<Partial<Record<TransitionWindowField, CustomFieldType>>> =
  {
    description: 'long_text',
    deadline: 'datetime',
    assignee: 'user',
    plannedMinutes: 'number',
    endDate: 'date',
  };

/** Тип стандартного поля формы создания (#432, Р2, #1748). */
export const CREATION_SLOT_TYPES: Readonly<
  Partial<Record<TaskCreationSystemKey, CustomFieldType>>
> = {
  description: 'long_text',
  deadline: 'datetime',
  assignee: 'user',
  coexecutors: 'user',
  observers: 'user',
  priority: 'enum',
  project: 'project',
};

/** Множественные системные слоты формы создания (#1748). */
export const CREATION_MULTI_SLOTS = new Set<string>(['coexecutors', 'observers']);

/** Описание целевого слота формулы для семантической валидации. */
export interface FormulaSlotTarget {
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
  /** Пропускать ошибки, уже пойманные `checkFormulaShape` в общей грамматике. */
  dedupShape?: boolean;
}

/** Ссылки на элемент маршрута, в котором найдена проблема формулы. */
export type FormulaProblemRefs = Pick<
  WorkflowProblem,
  'transitionId' | 'actionId' | 'creationField' | 'ruleId' | 'branchId'
>;

/** Проверяет одну формулу слота и при семантической ошибке добавляет проблему в массив. */
export function checkSingleSlotFormula(
  problems: WorkflowProblem[],
  hostKind: FormulaHostKind,
  meta: FormulaRegistryMeta,
  ast: FormulaNode,
  target: FormulaSlotTarget,
  refs: FormulaProblemRefs,
): void {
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
  // семантические отказы от `meta` (`type_mismatch`, `source_forbidden`) репортим здесь (#632, #1808).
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
}

/** Подпись поля окна: имя атрибута или стандартное название поля карточки. */
export function windowSlotLabel(
  key: string,
  definitions: readonly CustomFieldDefinition[],
): string {
  const id = customFieldIdOfKey(key);
  if (id !== null) {
    return definitions.find((definition) => definition.id === id)?.name ?? key;
  }
  return ui.automation.requirableFields[key as TransitionWindowField] ?? key;
}

/** Тип поля слота: атрибут — тип определения, системное поле — таблица. */
export function slotFieldType(
  key: string,
  definitions: readonly CustomFieldDefinition[],
  systemTypes: Readonly<Partial<Record<string, CustomFieldType>>>,
): CustomFieldType | null {
  const id = customFieldIdOfKey(key);
  if (id !== null) return definitions.find((definition) => definition.id === id)?.type ?? null;
  return systemTypes[key] ?? null;
}

/** Множественный ли слот: атрибут (`settings.multiple`) или `coexecutors`/`observers` (#1748). */
export function slotFieldMultiple(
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
export function registryMetaOf(definitions: readonly CustomFieldDefinition[]): FormulaRegistryMeta {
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
function detailOf(target: FormulaSlotTarget, code: string): string {
  if (code === 'source_forbidden') {
    return `«${target.label}»: ${ui.formulas.shapeIssues.source_forbidden}`;
  }
  const type = target.type ? ` — ${ui.customFields.types[target.type]}` : '';
  return `«${target.label}»: ${ui.formulas.errors.type_mismatch}${type}`;
}
