import { customFieldKey, type WorkflowCondition } from '@nodus/contracts';

import type {
  CatalogProcessType,
  CatalogStage,
  CatalogTransition,
  CatalogWorkflow,
} from './catalog-content.js';
import { catalogUuid } from './catalog-ids.js';
import {
  ADJACENT_ASSIGNMENT_TYPE,
  ADJACENT_ASSIGNMENT_WORKFLOW,
  ASSIGNMENT_CATALOG_REVISION,
  ASSIGNMENT_ISSUE_WINDOW,
  ASSIGNMENT_REJECT_WINDOW,
  ASSIGNMENT_TASK_ISSUES_TAB,
  dictItemRef,
  fieldNumRef,
  NEXT_VERSION_FORMULA,
  VERSION_LABEL_FORMULA,
} from './system-catalog-assignments.js';
import {
  ASSIGNMENT_SEED_FIELD_IDS as F,
  ASSIGNMENT_SEED_REGISTRY_IDS as R,
  CONTRACT_SEED_EXISTING_IDS as E,
} from './system-catalog-assignments-ids.js';

/**
 * Системные типы сметного контура посева #638 (ADR-0021 «засев один раз», ADR-0065):
 * - «Задание сметчикам» (`estimator_assignment`) — создаётся схемой после «Выдано в печать»
 *   при «Сметная документация = да»; на «Принять» создаёт связанную работу «Смета»;
 * - «Смета» (`estimate`) — рабочая задача с закреплённой вкладкой «Чат задания».
 */
const creator: WorkflowCondition = { kind: 'role_in', roles: ['creator'] };
const assignee: WorkflowCondition = { kind: 'role_in', roles: ['assignee'] };
const owners: WorkflowCondition = { kind: 'role_in', roles: ['assignee', 'creator'] };

/** Компактный конструктор сервисного перехода в меню (Отменить / Возобновить). */
const menuTr = (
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

const ESTIMATOR_STAGES: CatalogStage[] = [
  {
    code: 'in_review',
    name: 'На ознакомлении',
    color: 'info',
    systemState: 'active',
    isInitial: true,
  },
  { code: 'preparation', name: 'На доработке', color: 'warning', systemState: 'active' },
  {
    code: 'accepted',
    name: 'Принято',
    color: 'success',
    systemState: 'closed',
    outcome: 'success',
    resultIssued: true,
  },
  {
    code: 'cancelled',
    name: 'Отменено',
    color: 'danger',
    systemState: 'closed',
    outcome: 'cancelled',
  },
];

const ESTIMATOR_TRANSITIONS: CatalogTransition[] = [
  {
    code: 'accept',
    name: 'Принять и назначить исполнителя',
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
        kind: 'add_registry_row',
        registryId: R.issues,
        writes: [
          { field: customFieldKey(F.rowTask), value: { kind: 'self_ref' } },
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
        saveToField: customFieldKey(F.lastIssueRow),
      },
      {
        id: catalogUuid('task.estimator_assignment', 'step', 'create_estimate'),
        kind: 'create_tasks',
        templateId: '@template:estimate/create',
        place: { kind: 'related', relation: 'relates' },
        mode: { kind: 'single' },
        untilClosed: false,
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
        kind: 'add_registry_row',
        registryId: R.issues,
        writes: [
          { field: customFieldKey(F.rowTask), value: { kind: 'self_ref' } },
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
        saveToField: customFieldKey(F.lastIssueRow),
      },
    ],
  },
  {
    code: 'reissue',
    name: 'Повторить выдачу',
    from: 'preparation',
    to: 'in_review',
    display: 'primary',
    intent: 'action',
    rules: { conditions: [creator] },
    form: ASSIGNMENT_ISSUE_WINDOW,
  },
  menuTr('cancel', 'Отменить', null, 'cancelled', creator),
  menuTr('reopen_accepted', 'Возобновить', 'accepted', 'in_review', creator),
  menuTr('reopen_cancelled', 'Возобновить', 'cancelled', 'in_review', creator),
];

export const ESTIMATOR_ASSIGNMENT_TYPE: CatalogProcessType = {
  code: 'estimator_assignment',
  name: 'Задание сметчикам',
  category: 'task',
  icon: 'calculator',
  color: 'warning',
  description: 'Задание в сметный отдел после выдачи комплекта или изменения в печать',
  sortOrder: 6,
  withoutProject: false,
  folderKindName: 'Комплект',
  allowedProjectTypeIds: [E.contractProjectType],
  defaultTabs: [ASSIGNMENT_TASK_ISSUES_TAB],
  fieldBindings: [
    { fieldId: F.filePaths },
    { fieldId: F.whatChanged },
    { fieldId: F.issueKind },
    { fieldId: F.version },
    { fieldId: F.lastIssueRow },
    { fieldId: F.rejectReason },
  ],
};

export const ESTIMATE_PROCESS_TYPE: CatalogProcessType = {
  code: 'estimate',
  name: 'Смета',
  category: 'task',
  icon: 'calculator',
  color: 'success',
  description: 'Разработка сметной документации по принятому заданию сметчикам',
  sortOrder: 7,
  withoutProject: false,
  folderKindName: 'Комплект',
  allowedProjectTypeIds: [E.contractProjectType],
  defaultTabs: [
    {
      id: 'assignment-chat',
      title: 'Чат задания',
      source: { kind: 'related_chat', relationKind: 'relates' },
    },
  ],
  templates: [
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
  ],
};

const ESTIMATE_WORKFLOW: CatalogWorkflow = {
  code: 'task.estimate',
  name: 'Смета',
  kind: 'task',
  revision: ASSIGNMENT_CATALOG_REVISION,
  stages: [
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
  ],
  transitions: [
    {
      code: 'to_review',
      name: 'Отправить на проверку',
      from: 'in_work',
      to: 'on_review',
      display: 'primary',
      rules: { conditions: [assignee] },
    },
    {
      code: 'approve',
      name: 'Принять смету',
      from: 'on_review',
      to: 'done',
      display: 'primary',
      rules: { conditions: [creator] },
    },
    {
      code: 'return_work',
      name: 'Вернуть на доработку',
      from: 'on_review',
      to: 'in_work',
      display: 'button',
      rules: { conditions: [creator] },
    },
    menuTr('cancel', 'Отменить', null, 'cancelled', owners),
    menuTr('reopen_done', 'Возобновить', 'done', 'in_work', owners),
    menuTr('reopen_cancelled', 'Возобновить', 'cancelled', 'in_work', owners),
  ],
};

/** Все типы задач и маршруты посева #638 (сначала «Смета», т.к. её шаблон нужен «Заданию сметчикам»). */
export const ASSIGNMENT_CATALOG_PROCESS_TYPES: readonly {
  type: CatalogProcessType;
  workflow: CatalogWorkflow;
}[] = [
  { type: ESTIMATE_PROCESS_TYPE, workflow: ESTIMATE_WORKFLOW },
  { type: ADJACENT_ASSIGNMENT_TYPE, workflow: ADJACENT_ASSIGNMENT_WORKFLOW },
  {
    type: ESTIMATOR_ASSIGNMENT_TYPE,
    workflow: {
      code: 'task.estimator_assignment',
      name: 'Задание сметчикам',
      kind: 'task',
      revision: ASSIGNMENT_CATALOG_REVISION,
      stages: ESTIMATOR_STAGES,
      transitions: ESTIMATOR_TRANSITIONS,
    },
  },
];
