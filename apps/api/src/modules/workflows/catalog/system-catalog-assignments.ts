import {
  customFieldKey,
  type CreationForm,
  type FormulaNode,
  type TransitionForm,
  type WorkflowCondition,
} from '@nodus/contracts';

import type {
  CatalogProcessType,
  CatalogStage,
  CatalogTransition,
  CatalogWorkflow,
} from './catalog-content.js';
import {
  ASSIGNMENT_SEED_FIELD_IDS as F,
  ASSIGNMENT_SEED_REGISTRY_IDS as R,
  CONTRACT_SEED_EXISTING_IDS as E,
} from './system-catalog-assignments-ids.js';

/**
 * Системный тип задачи «Задание смежнику» и общие формулы/окна посева #638
 * (ADR-0021 «засев один раз», ADR-0065). Типы сметного контура («Задание сметчикам»
 * и «Смета») вынесены в `system-catalog-estimates.ts` (лимит строк I5).
 */
export const ASSIGNMENT_CATALOG_REVISION = 3;

export const fieldNumRef = (id: string) => `@field_number:${id}` as unknown as number;
export const dictItemRef = (dict: string, code: string) =>
  `@dict_item:${dict}/${code}` as unknown as string;

const creator: WorkflowCondition = { kind: 'role_in', roles: ['creator'] };
const assignee: WorkflowCondition = { kind: 'role_in', roles: ['assignee'] };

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

/** Формула текстовой метки версии для строки реестра «Выдачи заданий». */
export const VERSION_LABEL_FORMULA: FormulaNode = {
  kind: 'op',
  op: 'concat',
  args: [
    { kind: 'literal', value: 'Версия ' },
    { kind: 'field', source: { kind: 'self' }, number: fieldNumRef(F.version), name: 'Версия' },
  ],
};

/** Форма окна выдачи задания (вид выдачи, пути к файлам, что изменилось). */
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

/** Форма окна отклонения задания (причина отклонения — обязательность задаётся валидатором). */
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

const ADJACENT_STAGES: CatalogStage[] = [
  {
    code: 'preparation',
    name: 'Подготовка',
    color: 'neutral',
    systemState: 'active',
    isInitial: true,
  },
  { code: 'in_review', name: 'На ознакомлении', color: 'info', systemState: 'active' },
  { code: 'accepted', name: 'Принято', color: 'success', systemState: 'done', resultIssued: true },
  {
    code: 'cancelled',
    name: 'Отменено',
    color: 'danger',
    systemState: 'closed',
    outcome: 'cancelled',
  },
];

/** Общие шаги выдачи задания (первая выдача и выдача новой версии): сброс причины и новая строка реестра. */
const ISSUE_STEPS: CatalogTransition['steps'] = [
  {
    kind: 'set_fields',
    target: { subject: { kind: 'self' }, where: [] },
    writes: [{ field: customFieldKey(F.rejectReason), value: { kind: 'value', value: null } }],
  },
  {
    kind: 'add_registry_row',
    registryId: R.issues,
    writes: [
      { field: customFieldKey(F.rowTask), value: { kind: 'self_ref' } },
      {
        field: customFieldKey(F.rowState),
        value: { kind: 'value', value: dictItemRef('assignment-issue-state', 'in_review') },
      },
    ],
    saveToField: customFieldKey(F.lastIssueRow),
  },
];

const ADJACENT_TRANSITIONS: CatalogTransition[] = [
  {
    code: 'issue',
    name: 'Выдать',
    from: 'preparation',
    to: 'in_review',
    display: 'primary',
    intent: 'action',
    rules: {
      conditions: [creator],
      validators: [{ kind: 'fields_required', fields: [customFieldKey(F.issueKind)] }],
    },
    form: ASSIGNMENT_ISSUE_WINDOW,
    steps: ISSUE_STEPS,
  },
  {
    code: 'accept',
    name: 'Принять',
    from: 'in_review',
    to: 'accepted',
    display: 'primary',
    intent: 'action',
    rules: { conditions: [assignee] },
    steps: [
      {
        kind: 'set_fields',
        target: { subject: { kind: 'self' }, where: [] },
        writes: [
          {
            field: customFieldKey(F.version),
            value: { kind: 'formula', formula: NEXT_VERSION_FORMULA },
          },
        ],
      },
      {
        kind: 'update_registry_row',
        registryId: R.issues,
        scope: 'ref_field',
        refField: customFieldKey(F.lastIssueRow),
        writes: [
          {
            field: customFieldKey(F.rowState),
            value: { kind: 'value', value: dictItemRef('assignment-issue-state', 'accepted') },
          },
          {
            field: customFieldKey(F.rowVersion),
            value: { kind: 'formula', formula: VERSION_LABEL_FORMULA },
          },
          { field: customFieldKey(F.rowDecidedBy), value: { kind: 'actor' } },
          { field: customFieldKey(F.rowDecidedAt), value: { kind: 'today' } },
        ],
      },
    ],
  },
  {
    code: 'reject',
    name: 'Отклонить',
    from: 'in_review',
    to: 'preparation',
    display: 'button',
    intent: 'action',
    rules: {
      conditions: [assignee],
      validators: [{ kind: 'fields_required', fields: [customFieldKey(F.rejectReason)] }],
    },
    form: ASSIGNMENT_REJECT_WINDOW,
    steps: [
      {
        kind: 'update_registry_row',
        registryId: R.issues,
        scope: 'ref_field',
        refField: customFieldKey(F.lastIssueRow),
        writes: [
          {
            field: customFieldKey(F.rowState),
            value: { kind: 'value', value: dictItemRef('assignment-issue-state', 'rejected') },
          },
          { field: customFieldKey(F.rowDecidedBy), value: { kind: 'actor' } },
          { field: customFieldKey(F.rowDecidedAt), value: { kind: 'today' } },
          {
            field: customFieldKey(F.rowRejectReason),
            value: {
              kind: 'formula',
              formula: {
                kind: 'field',
                source: { kind: 'self' },
                number: fieldNumRef(F.rejectReason),
                name: 'Причина отклонения',
              },
            },
          },
        ],
      },
    ],
  },
  {
    code: 'reissue',
    name: 'Выдать новую версию',
    from: 'accepted',
    to: 'in_review',
    display: 'primary',
    intent: 'service',
    rules: {
      conditions: [creator],
      validators: [{ kind: 'fields_required', fields: [customFieldKey(F.issueKind)] }],
    },
    form: ASSIGNMENT_ISSUE_WINDOW,
    steps: ISSUE_STEPS,
  },
  {
    code: 'cancel',
    name: 'Отменить',
    from: null,
    to: 'cancelled',
    display: 'menu',
    intent: 'service',
    rules: { conditions: [creator] },
  },
  {
    code: 'reopen',
    name: 'Возобновить',
    from: 'cancelled',
    to: 'preparation',
    display: 'menu',
    intent: 'service',
    rules: { conditions: [creator] },
  },
];

const ADJACENT_CREATION_FORM: CreationForm = {
  fields: [
    { key: 'project', label: null, required: false, preset: null },
    { key: 'assignee', label: 'Получатель', required: false, preset: null },
    { key: customFieldKey(F.targetKit), label: null, required: false, preset: null },
    { key: customFieldKey(F.recipient), label: null, required: false, preset: null },
    { key: customFieldKey(F.issueKind), label: null, required: false, preset: null },
    { key: customFieldKey(F.filePaths), label: null, required: false, preset: null },
    { key: customFieldKey(F.whatChanged), label: null, required: false, preset: null },
  ],
  chips: [],
};

export const ADJACENT_ASSIGNMENT_TYPE: CatalogProcessType = {
  code: 'adjacent_assignment',
  name: 'Задание смежнику',
  category: 'task',
  icon: 'send',
  color: 'info',
  description: 'Задание от одного комплекта смежному с подтверждением ознакомления и версиями',
  sortOrder: 5,
  withoutProject: false,
  folderKindName: 'Комплект',
  allowedProjectTypeIds: [E.contractProjectType],
  defaultTabs: [ASSIGNMENT_TASK_ISSUES_TAB],
  creationForm: ADJACENT_CREATION_FORM,
  fieldBindings: [
    { fieldId: F.targetKit },
    { fieldId: F.recipient },
    { fieldId: F.filePaths },
    { fieldId: F.whatChanged },
    { fieldId: F.issueKind },
    { fieldId: F.version },
    { fieldId: F.lastIssueRow },
    { fieldId: F.rejectReason },
  ],
};

export const ADJACENT_ASSIGNMENT_WORKFLOW: CatalogWorkflow = {
  code: 'task.adjacent_assignment',
  name: 'Задание смежнику',
  kind: 'task',
  revision: ASSIGNMENT_CATALOG_REVISION,
  stages: ADJACENT_STAGES,
  transitions: ADJACENT_TRANSITIONS,
};
