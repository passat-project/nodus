import {
  customFieldKey,
  type FormulaNode,
  type TransitionForm,
  type WorkflowCondition,
} from '@nodus/contracts';

import type { CatalogStage, CatalogTemplate, CatalogTransition } from './catalog-content.js';
import {
  ASSIGNMENT_SEED_FIELD_IDS as F,
  ASSIGNMENT_SEED_REGISTRY_IDS as R,
  CONTRACT_SEED_EXISTING_IDS as E,
} from './system-catalog-assignments-ids.js';

/**
 * Общие константы, формулы, окна и хелперы системного посева #638
 * («Задание смежнику», «Задание сметчикам», «Смета»).
 */

export const ASSIGNMENT_CATALOG_REVISION = 4;

/** Плейсхолдер элемента справочника для системного каталога. */
export const dictItemRef = (dict: string, code: string) => `@dict_item:${dict}/${code}`;

/** Плейсхолдер номера атрибута для формул системного каталога. */
export const fieldNumRef = (fieldId: string) => `@field_number:${fieldId}` as unknown as number;

/** Служебные поля заданий, защищённые от ручной правки пользователем на всех стадиях (SEC-2). */
export const ASSIGNMENT_READONLY_FIELDS: readonly string[] = [
  customFieldKey(F.version),
  customFieldKey(F.lastIssueRow),
];

/** Компактный конструктор сервисного перехода в меню (Отменить / Возобновить). */
export const menuTr = (
  code: string,
  name: string,
  from: string | null,
  to: string,
  cond: WorkflowCondition,
): CatalogTransition => ({
  code,
  name,
  from,
  to,
  display: 'menu',
  intent: 'service',
  rules: { conditions: [cond] },
});

/** Ленивая формула инкремента номера версии: `if(len(concat(self.Версия, "")) > 0, self.Версия + 1, 1)`. */
export const NEXT_VERSION_FORMULA: FormulaNode = {
  kind: 'call',
  fn: 'if',
  args: [
    {
      kind: 'op',
      op: 'gt',
      args: [
        {
          kind: 'call',
          fn: 'len',
          args: [
            {
              kind: 'op',
              op: 'concat',
              args: [
                {
                  kind: 'field',
                  source: { kind: 'self' },
                  number: fieldNumRef(F.version),
                  name: 'Версия',
                },
                { kind: 'literal', value: '' },
              ],
            },
          ],
        },
        { kind: 'literal', value: 0 },
      ],
    },
    {
      kind: 'op',
      op: 'add',
      args: [
        {
          kind: 'field',
          source: { kind: 'self' },
          number: fieldNumRef(F.version),
          name: 'Версия',
        },
        { kind: 'literal', value: 1 },
      ],
    },
    { kind: 'literal', value: 1 },
  ],
};

/** Формула текстовой метки версии для строки реестра «Выдачи заданий»: `concat("Версия ", self.Версия)`. */
export const VERSION_LABEL_FORMULA: FormulaNode = {
  kind: 'op',
  op: 'concat',
  args: [
    { kind: 'literal', value: 'Версия ' },
    {
      kind: 'field',
      source: { kind: 'self' },
      number: fieldNumRef(F.version),
      name: 'Версия',
    },
  ],
};

/** Окно выдачи задания: вид выдачи, пути к файлам, что изменилось. */
export const ASSIGNMENT_ISSUE_WINDOW: TransitionForm = {
  enabled: true,
  sections: [
    {
      kind: 'fields',
      fields: [
        { key: customFieldKey(F.issueKind) },
        { key: customFieldKey(F.filePaths) },
        { key: customFieldKey(F.whatChanged) },
      ],
    },
  ],
};

/** Окно отклонения задания: причина отклонения обязательна валидатором перехода. */
export const ASSIGNMENT_REJECT_WINDOW: TransitionForm = {
  enabled: true,
  sections: [
    {
      kind: 'fields',
      fields: [{ key: customFieldKey(F.rejectReason) }],
    },
  ],
};

/** Закреплённая вкладка реестра «Выдачи» в рамке текущей задачи-задания. */
export const ASSIGNMENT_TASK_ISSUES_TAB = {
  id: 'assignment-issues',
  title: 'Выдачи',
  source: { kind: 'registry' as const, registryId: R.issues, scope: 'record' as const },
};

/** Шаблон задачи «Смета» (создаётся из «Задания сметчикам» с именем по комплекту). */
export const ESTIMATE_TEMPLATES: CatalogTemplate[] = [
  {
    code: 'create',
    name: 'Смета по заданию',
    title: {
      kind: 'op',
      op: 'concat',
      args: [
        { kind: 'literal', value: 'Смета — ' },
        {
          kind: 'system',
          source: { kind: 'folder_nearest', kindId: E.kitNodeKind },
          entity: 'node',
          key: 'name',
          name: 'Комплект',
        },
      ],
    },
    assignee: { kind: 'ask' },
    fields: [],
  },
];

/** Стадии маршрута «Смета» (простой цикл разработки и приёмки сметной документации). */
export const ESTIMATE_STAGES: CatalogStage[] = [
  { code: 'in_work', name: 'В работе', color: 'info', systemState: 'active', isInitial: true },
  { code: 'on_review', name: 'На проверке', color: 'warning', systemState: 'active' },
  {
    code: 'done',
    name: 'Выполнена',
    color: 'success',
    systemState: 'closed',
    outcome: 'success',
    resultIssued: true,
  },
  {
    code: 'cancelled',
    name: 'Отменена',
    color: 'danger',
    systemState: 'closed',
    outcome: 'cancelled',
  },
];
