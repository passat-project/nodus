import { customFieldKey, type CreationForm, type WorkflowCondition } from '@nodus/contracts';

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
import {
  ASSIGNMENT_CATALOG_REVISION,
  ASSIGNMENT_ISSUE_WINDOW,
  ASSIGNMENT_READONLY_FIELDS,
  ASSIGNMENT_REJECT_WINDOW,
  ASSIGNMENT_TASK_ISSUES_TAB,
  dictItemRef,
  fieldNumRef,
  menuTr,
  NEXT_VERSION_FORMULA,
  VERSION_LABEL_FORMULA,
} from './system-catalog-assignments-shared.js';

export {
  ASSIGNMENT_CATALOG_REVISION,
  ASSIGNMENT_ISSUE_WINDOW,
  ASSIGNMENT_REJECT_WINDOW,
  ASSIGNMENT_TASK_ISSUES_TAB,
  dictItemRef,
  fieldNumRef,
  NEXT_VERSION_FORMULA,
  VERSION_LABEL_FORMULA,
} from './system-catalog-assignments-shared.js';

/**
 * Системный тип задачи и маршрут «Задание смежнику» посева #638
 * (ADR-0021 «засев один раз», ADR-0065):
 * статусы «Подготовка → На ознакомлении → Принято» (+ «Отменено»), запись каждой выдачи
 * в реестр «Выдачи заданий», обновление строго своей последней строки (`scope: 'self', match: 'latest'`)
 * и нумерация версии только при принятии.
 */
const creator: WorkflowCondition = { kind: 'role_in', roles: ['creator'] };
const assignee: WorkflowCondition = { kind: 'role_in', roles: ['assignee'] };

const ADJACENT_STAGES: CatalogStage[] = [
  {
    code: 'preparation',
    name: 'Подготовка',
    color: 'neutral',
    systemState: 'active',
    isInitial: true,
    readOnlyFields: ASSIGNMENT_READONLY_FIELDS,
  },
  {
    code: 'in_review',
    name: 'На ознакомлении',
    color: 'info',
    systemState: 'active',
    readOnlyFields: ASSIGNMENT_READONLY_FIELDS,
  },
  {
    code: 'accepted',
    name: 'Принято',
    color: 'success',
    systemState: 'done',
    resultIssued: true,
    readOnlyFields: ASSIGNMENT_READONLY_FIELDS,
  },
  {
    code: 'cancelled',
    name: 'Отменено',
    color: 'danger',
    systemState: 'closed',
    outcome: 'cancelled',
    readOnlyFields: ASSIGNMENT_READONLY_FIELDS,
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
        scope: 'self',
        match: 'latest',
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
        scope: 'self',
        match: 'latest',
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
  menuTr('cancel', 'Отменить', null, 'cancelled', creator),
  menuTr('reopen', 'Возобновить', 'cancelled', 'preparation', creator),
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
