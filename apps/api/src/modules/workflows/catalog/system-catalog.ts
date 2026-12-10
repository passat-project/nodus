import { type WorkflowCondition, type WorkflowValidator } from '@nodus/contracts';

import { TASK_CATALOG_REVISION } from './catalog-revisions.js';
import { commentWindow, resultWindow } from './catalog-forms.js';
import type {
  CatalogNodeKindDef,
  CatalogProcessType,
  CatalogProjectTypeDef,
  CatalogProjectWorkflowPatch,
  CatalogSavedViewDef,
  CatalogStage,
  CatalogTransition,
  CatalogWorkflow,
} from './catalog-content.js';
import { buildAssignmentCatalog } from './system-catalog-assignment.js';
import { ASSIGNMENT_CATALOG_PROCESS_TYPES } from './system-catalog-estimates.js';
import {
  CONTRACT_PROJECT_TYPES,
  CONTRACT_SAVED_VIEWS,
  CONTRACT_WORKFLOW_PATCHES,
} from './system-catalog-contract.js';
import { KIT_NODE_KIND_CATALOG } from './system-catalog-kit-folder.js';
import { KIT_CATALOG_PROCESS_TYPES } from './system-catalog-kit.js';
import { LETTER_CATALOG_PROCESS_TYPES } from './system-catalog-letters.js';
import { buildQuickWorkflow, QUICK_PROCESS_TYPE } from './system-catalog-quick.js';

/**
 * Системный каталог маршрутов (ADR-0020; ревизия 2 — редактор #378/ADR-0021,
 * ревизия 3 — колонка «На утверждении» шаблона «Моего плана», ADR-0020
 * дополнение 2): данные, которыми владеет код, — «засев один раз»
 * (CatalogBootstrap применяет ревизию только пока маршрут не правили руками,
 * `customizedAt`). Тип «Быстрый» — в system-catalog-quick.ts (лимит строк
 * I5). Цели route_if задаются КОДАМИ стадий (routeTo) — в БД хранится uuid
 * (резолв при посеве).
 *
 * Ревизия #463: шаблоны задач типа (#436), действия без смены статуса (#633)
 * и правила (#448) — типы в catalog-content.ts, засев в catalog-seed.ts,
 * ссылки по кодам — в catalog-refs.ts.
 */

export { TASK_CATALOG_REVISION as CATALOG_REVISION } from './catalog-revisions.js';
export {
  catalogPostFunctions,
  type CatalogAction,
  type CatalogCondition,
  type CatalogFieldBinding,
  type CatalogNodeKindDef,
  type CatalogPress,
  type CatalogProcessType,
  type CatalogRule,
  type CatalogStage,
  type CatalogStep,
  type CatalogTemplate,
  type CatalogTransition,
  type CatalogWorkflow,
} from './catalog-content.js';

/** Системные виды папок для «засева один раз» после создания типов и шаблонов (#557). */
export const CATALOG_NODE_KINDS: readonly CatalogNodeKindDef[] = [KIT_NODE_KIND_CATALOG];

/** Системные сохранённые списки для «засева один раз» (#638). */
export const CATALOG_SAVED_VIEWS: readonly CatalogSavedViewDef[] = [...CONTRACT_SAVED_VIEWS];

/** Патчи системных маршрутов проектов для «засева один раз» (#638). */
export const CATALOG_PROJECT_WORKFLOW_PATCHES: readonly CatalogProjectWorkflowPatch[] = [
  ...CONTRACT_WORKFLOW_PATCHES,
];

/** Системные типы проектов (дерево, роли, схема, форма, вкладки) для «засева один раз» (#638). */
export const CATALOG_PROJECT_TYPES: readonly CatalogProjectTypeDef[] = [...CONTRACT_PROJECT_TYPES];

export const DEFAULT_SCHEME = { code: 'default', name: 'Схема по умолчанию' } as const;
export const DEFAULT_TASK_WORKFLOW_CODE = 'task.default';
export const QUICK_TASK_WORKFLOW_CODE = 'task.quick';

const assignee: WorkflowCondition = { kind: 'role_in', roles: ['assignee'] };
const creator: WorkflowCondition = { kind: 'role_in', roles: ['creator'] };
const doers: WorkflowCondition = { kind: 'role_in', roles: ['assignee', 'coexecutor'] };
const owners: WorkflowCondition = { kind: 'role_in', roles: ['assignee', 'creator'] };
const everyone: WorkflowCondition = {
  kind: 'role_in',
  roles: ['assignee', 'coexecutor', 'creator'],
};
const noOpenSubtasks: WorkflowValidator = { kind: 'no_open_subtasks' };

export const STAGE_NEW: CatalogStage = {
  code: 'new',
  name: 'Ожидает',
  color: 'neutral',
  systemState: 'backlog',
  isInitial: true,
};
export const STAGE_IN_PROGRESS: CatalogStage = {
  code: 'in_progress',
  name: 'В работе',
  color: 'success',
  systemState: 'active',
};
export const STAGE_PAUSED: CatalogStage = {
  code: 'paused',
  name: 'Приостановлена',
  color: 'warning',
  systemState: 'paused',
};
export const STAGE_POSTPONED: CatalogStage = {
  code: 'postponed',
  name: 'Отложена',
  color: 'neutral',
  systemState: 'paused',
};
export const STAGE_ON_CONTROL: CatalogStage = {
  code: 'on_control',
  name: 'На утверждении',
  color: 'warning',
  systemState: 'done',
};
export const STAGE_DONE: CatalogStage = {
  code: 'done',
  name: 'Завершена',
  color: 'info',
  systemState: 'closed',
  outcome: 'success',
};
export const STAGE_CANCELLED: CatalogStage = {
  code: 'cancelled',
  name: 'Отменена',
  color: 'danger',
  systemState: 'closed',
  outcome: 'cancelled',
};

const cancel = (): CatalogTransition => ({
  code: 'cancel',
  name: 'Отменить',
  from: null,
  to: 'cancelled',
  display: 'menu',
  intent: 'service',
  rules: { conditions: [creator] },
  form: commentWindow('Причина отмены', true),
});

export { commentWindow, resultWindow } from './catalog-forms.js';

const reopen = (): CatalogTransition => ({
  code: 'reopen',
  name: 'Восстановить',
  from: 'cancelled',
  to: 'new',
  display: 'button',
  intent: 'service',
  rules: { conditions: [creator] },
});

export const STANDARD_PROCESS_TYPE: CatalogProcessType = {
  code: 'task',
  name: 'Стандартный',
  category: 'task',
  icon: 'square-check',
  color: 'neutral',
  description: 'С утверждением постановщиком',
  sortOrder: 0,
};

const STANDARD_WORKFLOW: CatalogWorkflow = {
  code: DEFAULT_TASK_WORKFLOW_CODE,
  name: 'Стандартный',
  kind: 'task',
  revision: TASK_CATALOG_REVISION,
  stages: [
    STAGE_NEW,
    STAGE_IN_PROGRESS,
    STAGE_PAUSED,
    STAGE_POSTPONED,
    STAGE_ON_CONTROL,
    STAGE_DONE,
    STAGE_CANCELLED,
  ],
  transitions: [
    {
      code: 'start',
      name: 'Взять в работу',
      from: 'new',
      to: 'in_progress',
      display: 'primary',
      rules: { conditions: [doers] },
    },
    {
      code: 'complete',
      name: 'Завершить',
      from: 'in_progress',
      to: 'on_control',
      display: 'primary',
      // Постановщик сам себе исполнитель — сразу «Завершена».
      rules: { conditions: [assignee], validators: [noOpenSubtasks] },
      routeTo: 'done',
      routeWhen: 'approver_is_actor',
      form: resultWindow(),
    },
    {
      code: 'pause',
      name: 'Приостановить',
      from: 'in_progress',
      to: 'paused',
      display: 'button',
      intent: 'service',
      rules: { conditions: [doers] },
      form: commentWindow('Причина приостановки', true),
    },
    {
      code: 'continue',
      name: 'Продолжить',
      from: 'paused',
      to: 'in_progress',
      display: 'primary',
      rules: { conditions: [doers] },
    },
    {
      code: 'postpone',
      name: 'Отложить',
      from: 'paused',
      to: 'postponed',
      display: 'button',
      intent: 'service',
      rules: { conditions: [owners] },
    },
    {
      code: 'resume',
      name: 'Вернуть в работу',
      from: 'postponed',
      to: 'in_progress',
      display: 'primary',
      rules: { conditions: [everyone] },
    },
    {
      code: 'accept',
      name: 'Утвердить',
      from: 'on_control',
      to: 'done',
      display: 'primary',
      rules: { conditions: [creator], validators: [noOpenSubtasks] },
      // О9: без окна утверждающий не увидит «Что сдаёт исполнитель».
      form: commentWindow('Комментарий', false),
    },
    {
      code: 'return_control',
      name: 'Вернуть на доработку',
      from: 'on_control',
      to: 'in_progress',
      display: 'button',
      rules: { conditions: [creator] },
      form: commentWindow('Причина возврата', true),
    },
    {
      code: 'return_done',
      name: 'Возобновить',
      from: 'done',
      to: 'in_progress',
      display: 'button',
      intent: 'service',
      rules: { conditions: [owners] },
    },
    cancel(),
    reopen(),
  ],
};

/** Каталог: задачи (спека #378, раздел 10), письма (#55, Р5) и маршруты
 *  Вашурова «Комплект»/«Изменение» (#467, система не рушится на коллизии
 *  имён с пользовательскими типами — skip+warn в бутстрапе). Порядок важен:
 *  индексы массива читают тесты (письма — [2]); новые — в конец. */
export const CATALOG_PROCESS_TYPES: readonly {
  type: CatalogProcessType;
  workflow: CatalogWorkflow;
}[] = [
  { type: STANDARD_PROCESS_TYPE, workflow: STANDARD_WORKFLOW },
  {
    type: QUICK_PROCESS_TYPE,
    workflow: buildQuickWorkflow({
      newStage: STAGE_NEW,
      inProgress: STAGE_IN_PROGRESS,
      paused: STAGE_PAUSED,
      postponed: STAGE_POSTPONED,
      done: STAGE_DONE,
      cancelled: STAGE_CANCELLED,
    }),
  },
  ...LETTER_CATALOG_PROCESS_TYPES,
  ...KIT_CATALOG_PROCESS_TYPES,
  // «Поручение» (#463) — маршрут «Стандартной» и шаблон `assignment`, на
  // который ссылается шаг входящего (`@template:task.assignment/assignment`).
  ...buildAssignmentCatalog(STANDARD_WORKFLOW),
  // Типы заданий смежникам, сметчикам и «Смета» (#638, разрешены только в «Договоре»).
  ...ASSIGNMENT_CATALOG_PROCESS_TYPES,
];
