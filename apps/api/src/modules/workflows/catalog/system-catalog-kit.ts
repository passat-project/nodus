import { customFieldKey, type WorkflowCondition } from '@nodus/contracts';

import type {
  CatalogProcessType,
  CatalogRule,
  CatalogStage,
  CatalogTransition,
  CatalogWorkflow,
} from './catalog-content.js';
import { KIT_SEED_FIELD_IDS } from './system-catalog-kit-ids.js';
import {
  CHG_BOOK_NUMBER_FORMULA,
  CHG_CREATION_FORM,
  CHG_REPLACED_RULE,
  KIT_CREATION_FORM,
} from './system-catalog-kit-rules.js';

/**
 * Системные типы «Разработка комплекта» и «Изменение» (#467 → #557):
 * ревизия 3 (#557):
 * - переименование типа `kit` → «Разработка комплекта»;
 * - 9 линейных стадий (+ «Костяк готов» после «В разработке») + «Отменено»;
 * - отметка `resultIssued: true` и заморозка «Файла» (у «Изменения» — и реквизитов
 *   изменения) начиная с «Выдано в печать»;
 * - служебный/меню переход `close_issued` (позволяет и вручную, и правилом «Заменена»
 *   закрыть любую выданную работу комплекта);
 * - правило «Заменена» на `task.chg`: при выдаче изменения закрывает прежние выданные
 *   незакрытые работы комплекта без открытых подзадач с итогом «Заменена Изм. N».
 */
const KIT_CATALOG_REVISION = 3;

const owners: WorkflowCondition = { kind: 'role_in', roles: ['assignee', 'creator'] };

const KIT_LOCKED_ON_ISSUE = [customFieldKey(KIT_SEED_FIELD_IDS.file)] as const;
const CHG_LOCKED_ON_ISSUE = [
  customFieldKey(KIT_SEED_FIELD_IDS.file),
  customFieldKey(KIT_SEED_FIELD_IDS.reasonCode),
  customFieldKey(KIT_SEED_FIELD_IDS.basisLetter),
  customFieldKey(KIT_SEED_FIELD_IDS.basisText),
  customFieldKey(KIT_SEED_FIELD_IDS.sheets),
] as const;

/** Линейные стадии маршрутов «Разработка комплекта» и «Изменение» (#557). */
function kitStages(lockedOnIssue: readonly string[]): CatalogStage[] {
  const locked = [...lockedOnIssue];
  return [
    {
      code: 'in_development',
      name: 'В разработке',
      color: 'neutral',
      systemState: 'backlog',
      isInitial: true,
    },
    { code: 'skeleton_ready', name: 'Костяк готов', color: 'info', systemState: 'active' },
    {
      code: 'sent_for_review',
      name: 'Передано заказчику на просмотр',
      color: 'info',
      systemState: 'active',
    },
    {
      code: 'remarks_received',
      name: 'Замечания получены',
      color: 'warning',
      systemState: 'active',
    },
    { code: 'agreed', name: 'Согласовано', color: 'success', systemState: 'active' },
    {
      code: 'sent_to_print',
      name: 'Выдано в печать',
      color: 'info',
      systemState: 'active',
      resultIssued: true,
      readOnlyFields: locked,
    },
    {
      code: 'handed_over',
      name: 'Передано по накладной',
      color: 'success',
      systemState: 'active',
      resultIssued: true,
      readOnlyFields: locked,
    },
    {
      code: 'state_review',
      name: 'Согласование в госорганах',
      color: 'warning',
      systemState: 'active',
      resultIssued: true,
      readOnlyFields: locked,
    },
    {
      code: 'finished',
      name: 'Завершено',
      color: 'info',
      systemState: 'closed',
      outcome: 'success',
      resultIssued: true,
      readOnlyFields: locked,
    },
    {
      code: 'cancelled',
      name: 'Отменено',
      color: 'danger',
      systemState: 'closed',
      outcome: 'cancelled',
      readOnlyFields: locked,
    },
  ];
}

const LINEAR_TRANSITION_NAMES = [
  'Костяк готов',
  'Передать заказчику на просмотр',
  'Получить замечания',
  'Согласовать',
  'Выдать в печать',
  'Передать по накладной',
  'Направить в госорганы',
  'Завершить',
] as const;

/** Собирает линейный маршрут комплекта/изменения + завершение выданной и отмену. */
function buildKitWorkflow(def: {
  code: string;
  name: string;
  lockedOnIssue: readonly string[];
  rules?: CatalogRule[];
}): CatalogWorkflow {
  const stages = kitStages(def.lockedOnIssue);
  const linearStages = stages.slice(0, -1); // без `cancelled`
  const linearTransitions: CatalogTransition[] = linearStages.slice(1).map((stage, index) => ({
    code: `to_${stage.code}`,
    name: LINEAR_TRANSITION_NAMES[index]!,
    from: linearStages[index]!.code,
    to: stage.code,
    display: 'primary',
    rules: { conditions: [owners] },
  }));
  // Переходы завершения из промежуточных выданных стадий (`sent_to_print` и `handed_over`,
  // а из `state_review` уже ведёт `to_finished`). Используются вручную в меню и правилом
  // «Заменена» (`outcome: 'success'`); на невыданных стадиях кнопка отсутствует и недоступна.
  const closeIssuedTransitions: CatalogTransition[] = [
    {
      code: 'close_from_print',
      name: 'Завершить выпуск',
      from: 'sent_to_print',
      to: 'finished',
      display: 'menu',
      intent: 'action',
      rules: { conditions: [owners] },
    },
    {
      code: 'close_from_handed_over',
      name: 'Завершить выпуск',
      from: 'handed_over',
      to: 'finished',
      display: 'menu',
      intent: 'action',
      rules: { conditions: [owners] },
    },
  ];
  const cancelTransition: CatalogTransition = {
    code: 'cancel',
    name: 'Отменить',
    from: null,
    to: 'cancelled',
    display: 'menu',
    intent: 'service',
    rules: { conditions: [owners] },
  };
  return {
    code: def.code,
    name: def.name,
    kind: 'task',
    revision: KIT_CATALOG_REVISION,
    stages,
    transitions: [...linearTransitions, ...closeIssuedTransitions, cancelTransition],
    ...(def.rules ? { rules: def.rules } : {}),
  };
}

export const KIT_PROCESS_TYPE: CatalogProcessType = {
  code: 'kit',
  name: 'Разработка комплекта',
  category: 'task',
  icon: 'file-text',
  color: 'info',
  description: 'Первичная разработка комплекта: от костяка до выдачи в печать и госорганов',
  sortOrder: 2,
  withoutProject: false,
  folderKindName: 'Комплект',
  creationForm: KIT_CREATION_FORM,
  fieldBindings: [{ fieldId: KIT_SEED_FIELD_IDS.file }],
};

export const CHG_PROCESS_TYPE: CatalogProcessType = {
  code: 'chg',
  name: 'Изменение',
  category: 'task',
  icon: 'pencil-ruler',
  color: 'warning',
  description: 'Выпуск изменения комплекта с нумерацией Изм. N и записью в книгу изменений',
  sortOrder: 3,
  withoutProject: false,
  folderKindName: 'Комплект',
  creationForm: CHG_CREATION_FORM,
  fieldBindings: [
    { fieldId: KIT_SEED_FIELD_IDS.file },
    { fieldId: KIT_SEED_FIELD_IDS.revision, numberOnCreate: true },
    { fieldId: KIT_SEED_FIELD_IDS.reasonCode },
    { fieldId: KIT_SEED_FIELD_IDS.basisLetter },
    { fieldId: KIT_SEED_FIELD_IDS.basisText },
    { fieldId: KIT_SEED_FIELD_IDS.sheets },
    { fieldId: KIT_SEED_FIELD_IDS.bookRow },
    {
      fieldId: KIT_SEED_FIELD_IDS.bookNumberOnTask,
      defaultFormula: CHG_BOOK_NUMBER_FORMULA,
      requiresFields: [KIT_SEED_FIELD_IDS.bookRow, KIT_SEED_FIELD_IDS.changeNumber],
    },
  ],
  templates: [
    {
      code: 'create',
      name: 'Изменение комплекта',
      title: { kind: 'literal', value: 'Изменение' },
      assignee: { kind: 'ask' },
      fields: [],
    },
  ],
};

export const KIT_CATALOG_PROCESS_TYPES: readonly {
  type: CatalogProcessType;
  workflow: CatalogWorkflow;
}[] = [
  {
    type: KIT_PROCESS_TYPE,
    workflow: buildKitWorkflow({
      code: 'task.kit',
      name: 'Разработка комплекта',
      lockedOnIssue: KIT_LOCKED_ON_ISSUE,
    }),
  },
  {
    type: CHG_PROCESS_TYPE,
    workflow: buildKitWorkflow({
      code: 'task.chg',
      name: 'Изменение',
      lockedOnIssue: CHG_LOCKED_ON_ISSUE,
      rules: [CHG_REPLACED_RULE],
    }),
  },
];
