import {
  normalizeTypeConfig,
  type AuthUser,
  type CreationForm,
  type FormulaNode,
  type ProcessType,
  type WorkflowStartBranch,
} from '@nodus/contracts';

import type { CatalogStage } from '../ports/process-catalog-reader.port.js';

/** Общие фикстуры для тестов `ResolveCreationService` и публикации веток старта (#1808). */

export const TYPE_ID = '11111111-1111-4111-8111-111111111111';
export const WF_ID = '22222222-2222-4222-8222-222222222222';
export const STAGE_OPEN = '33333333-3333-4333-8333-333333333331';
export const STAGE_DONE = '33333333-3333-4333-8333-333333333332';
export const STAGE_CLOSED = '33333333-3333-4333-8333-333333333333';
export const BRANCH_PART = '44444444-4444-4444-8444-444444444441';
export const BRANCH_SECOND = '44444444-4444-4444-8444-444444444442';
export const CF_HOURS = '55555555-5555-4555-8555-555555555551';
export const CF_EMP_ONLY = '55555555-5555-4555-8555-555555555552';
export const USER_ID = '66666666-6666-4666-8666-666666666661';
export const SECRET_PROJECT_ID = '77777777-7777-4777-8777-777777777771';

/** Базовая форма типа: описание без пресета и скрытый пресет приоритета. */
export const BASE_FORM: CreationForm = {
  fields: [
    { key: 'description', label: null, required: false, preset: null },
    { key: 'priority', label: null, required: false, preset: 'high' },
  ],
  chips: [],
};

/** Собственная форма ветки неполной ставки: обязательные трудозатраты + скрытый пресет. */
export const PART_TIME_FORM: CreationForm = {
  fields: [
    { key: `cf.${CF_HOURS}`, label: 'Трудозатраты', required: true, preset: null },
    { key: 'priority', label: null, required: false, preset: 'urgent' },
  ],
  chips: [],
};

/** Условие pre-open: `Текущий пользователь · Ставка < 1`. */
export const WORK_RATE_LT_1: FormulaNode = {
  kind: 'op',
  op: 'lt',
  args: [
    { kind: 'system', source: { kind: 'current_user' }, entity: 'employee', key: 'workRate' },
    { kind: 'literal', value: 1 },
  ],
};

/** Сборка фикстуры `ProcessType` с заданными ветками старта. */
export function makeResolveCreationType(startBranches: WorkflowStartBranch[] = []): ProcessType {
  return {
    id: TYPE_ID,
    code: 'overtime',
    name: 'Переработка',
    category: 'task',
    direction: null,
    icon: 'calendar-clock',
    color: 'warning',
    description: '',
    creatable: true,
    isSystem: false,
    sortOrder: 0,
    archivedAt: null,
    workflowId: WF_ID,
    config: normalizeTypeConfig({}),
    creationForm: BASE_FORM,
    startBranches,
    viewer: { canView: true, canCreate: true },
    numbering: null,
  };
}

/** Фикстура живых стадий маршрута (начальная open + done + closed). */
export const RESOLVE_CREATION_STAGES: CatalogStage[] = [
  {
    id: STAGE_OPEN,
    workflowId: WF_ID,
    code: null,
    name: 'На разрешении',
    color: 'info',
    systemState: 'backlog',
    outcome: null,
    isInitial: true,
    sortOrder: 0,
    archivedAt: null,
  },
  {
    id: STAGE_DONE,
    workflowId: WF_ID,
    code: null,
    name: 'На подтверждении',
    color: 'warning',
    systemState: 'done',
    outcome: null,
    isInitial: false,
    sortOrder: 1,
    archivedAt: null,
  },
  {
    id: STAGE_CLOSED,
    workflowId: WF_ID,
    code: null,
    name: 'Одобрена',
    color: 'success',
    systemState: 'closed',
    outcome: 'success',
    isInitial: false,
    sortOrder: 2,
    archivedAt: null,
  },
];

/** Сборка пользователя для HTTP-вызовов. */
export function makeResolveCreationUser(permissions: string[] = []): AuthUser {
  return {
    id: USER_ID,
    email: 'olya@passat.by',
    displayName: 'Оля',
    permissions,
  } as unknown as AuthUser;
}
