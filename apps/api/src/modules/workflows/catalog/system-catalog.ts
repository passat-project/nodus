import {
  type pressConfigSchema,
  type StageOutcome,
  type TransitionDisplay,
  type TransitionForm,
  type WorkflowCondition,
  type WorkflowTransitionIntent,
  type WorkflowTransitionRules,
  type WorkflowValidator,
} from '@nodus/contracts';
import type { z } from 'zod';

import { TASK_CATALOG_REVISION } from './catalog-revisions.js';
import { commentWindow, resultWindow } from './catalog-forms.js';
import type {
  CatalogAction,
  CatalogRule,
  CatalogStep,
  CatalogTemplate,
} from './catalog-content.js';
import { buildAssignmentCatalog } from './system-catalog-assignment.js';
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
export type {
  CatalogAction,
  CatalogCondition,
  CatalogRule,
  CatalogStep,
  CatalogTemplate,
} from './catalog-content.js';

export interface CatalogStage {
  code: string;
  name: string;
  color: 'neutral' | 'info' | 'success' | 'warning' | 'danger';
  systemState: 'backlog' | 'active' | 'paused' | 'done' | 'closed';
  outcome?: StageOutcome;
  /** «Результат выдан» (#635, #557). */
  resultIssued?: boolean;
  /** Поля «только чтение» на этом статусе (#557). */
  readOnlyFields?: readonly string[];
  isInitial?: boolean;
}

/** Сбор отметок кнопки (#434) — вход схемы `pressConfig`: источник обязателен,
 *  умолчания (`order`, `excludeAuthor`) дозаполняет разбор при посеве
 *  (`parsePress`), в данных каталога их писать не обязательно. */
export type CatalogPress = z.input<typeof pressConfigSchema>;

export interface CatalogTransition {
  code: string;
  name: string;
  /** null — из любой стадии. */
  from: string | null;
  to: string;
  display: TransitionDisplay;
  /** Смысл кнопки (#430): action по умолчанию, service — пауза/отмена. */
  intent?: WorkflowTransitionIntent;
  rules: Partial<WorkflowTransitionRules>;
  /** Цель пост-функции route_if (код стадии; резолвится при посеве). */
  routeTo?: string;
  /** Условие route_if (#430): по полям (старое) или по актору (новое). */
  routeWhen?: 'creator_is_assignee' | 'approver_is_actor';
  /** Окно при нажатии (#380, ревизия 4); пусто — окно выключено. */
  form?: TransitionForm;
  /** Сбор отметок «кнопку жмут несколько» (#434); пусто — обычная кнопка. */
  press?: CatalogPress;
  /** Пост-действия сверх route_if (#55: `assign_number` у регистрации). */
  steps?: CatalogStep[];
}

export interface CatalogWorkflow {
  code: string;
  name: string;
  /** Вид маршрута = категория типа процесса (task | letter). */
  kind: 'task' | 'letter';
  /** Ревизия каталога этого маршрута (#55): у задач и писем она своя —
   *  правка писем в #463/#464 не поднимает версии маршрутов задач. */
  revision: number;
  stages: CatalogStage[];
  transitions: CatalogTransition[];
  /** Действия без смены статуса (#633): та же строка `workflow_actions`, что
   *  у публикации документа; вне каталога живые действия архивируются. */
  actions?: CatalogAction[];
  /** Правила процесса (#448): живут в `workflows.rules` документа маршрута,
   *  id — стабильный uuid v5 от кодов маршрута и правила. */
  rules?: CatalogRule[];
}

export interface CatalogProcessType {
  code: string;
  name: string;
  /** Категория типа процесса (ADR-0024); у задач — умолчание БД, но
   *  каталог пишет её явно: письма не должны зависеть от дефолта. */
  category: 'task' | 'letter';
  /** Направление письма (у задач null). */
  direction?: 'incoming' | 'outgoing';
  icon: string;
  color: 'neutral' | 'info' | 'success' | 'warning' | 'danger';
  description: string;
  /** Порядок в библиотеке типов (дефолт выбора — первый). */
  sortOrder: number;
  /** Серия нумерации (#55 → #630): каталог создаёт её по коду с правилом
   *  «общий разрез, каждый год, префикс-ГГГГ/N» и пишет id в
   *  `config.numbering` типа. Только у писем. */
  numbering?: { code: string; prefix: string; name: string };
  /** Можно создавать без проекта (#665): у документных работ внутри проекта
   *  (комплект, изменение) — false; по умолчанию true. */
  withoutProject?: boolean;
  /** Вид папки, в котором создаётся тип (#665): посев привязывает к живому
   *  виду с этим именем, если он есть. */
  folderKindName?: string;
  /** Шаблоны задач типа (#436): сеются вместе с типом до маршрутов — шаги
   *  «Создать задачи по шаблону» ссылаются на них по коду. */
  templates?: CatalogTemplate[];
}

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
];

/** Пост-функции каталога: явные (#55 `assign_number`) + route_if с целью по
 *  коду стадии → uuid при посеве. */
export function catalogPostFunctions(
  t: CatalogTransition,
  stageIdByCode: Map<string, string>,
): CatalogStep[] {
  const explicit = t.steps ?? [];
  if (!t.routeTo) return [...explicit];
  const target = stageIdByCode.get(t.routeTo);
  if (!target) return [...explicit];
  return [
    ...explicit,
    { kind: 'route_if', when: t.routeWhen ?? 'creator_is_assignee', toStageId: target },
  ];
}
