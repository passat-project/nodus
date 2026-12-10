import {
  stepConditionSchema,
  workflowStepSchema,
  type CreationForm,
  type ListEntity,
  type ListGroup,
  type ListSort,
  type ListTotal,
  type ListViewColumn,
  type NodeKindForm,
  type PinnedCardTab,
  type pressConfigSchema,
  type ProjectTypeForm,
  type ProjectTypeRoles,
  type StageOutcome,
  type TaskTemplateBody,
  type TransitionDisplay,
  type TransitionForm,
  type WorkflowRuleEvent,
  type WorkflowTransitionIntent,
  type WorkflowTransitionRules,
} from '@nodus/contracts';
import { z } from 'zod';

/**
 * Типы содержимого системного каталога сверх стадий и кнопок (#463):
 * шаблоны задач типа (#436), действия без смены статуса (#633) и правила
 * процесса (#448). Отдельный файл — `system-catalog.ts` на пределе размера
 * (I5); имена реэкспортируются из него, импорт остаётся одним.
 */

/** Шаг каталога — вход схемы `workflowStepSchema`: значения по умолчанию
 *  (`condition`, `writes`, `comment`, `runTargetSteps`, `untilClosed`)
 *  дозаполняет разбор при посеве, в данных каталога их писать не нужно. */
export type CatalogStep = z.input<typeof workflowStepSchema>;

/** Условие правила (#448) — вход `stepConditionSchema` (та же причина). */
export type CatalogCondition = z.input<typeof stepConditionSchema>;

/** Действие каталога (#633): кнопка без смены статуса. Поля — как у
 *  перехода; `stage: null` — «в любом статусе». */
export interface CatalogAction {
  code: string;
  name: string;
  /** Код стадии своего маршрута или null — «в любом статусе». */
  stage: string | null;
  display: TransitionDisplay;
  rules?: Partial<WorkflowTransitionRules>;
  form?: TransitionForm;
  steps?: CatalogStep[];
}

/** Правило каталога (#448): «событие → условия → шаги» без нажатия.
 *  Системное — без владельца (`ownerId: null`). */
export interface CatalogRule {
  code: string;
  name: string;
  event: WorkflowRuleEvent;
  conditions?: CatalogCondition[];
  steps?: CatalogStep[];
  /** Срабатывать и на изменения, сделанные кнопками и правилами. */
  onAutomation?: boolean;
  enabled?: boolean;
  /** UUID атрибутов, без которых правило не имеет смысла (при отсутствии в БД — мягкий пропуск, #557). */
  requiresFields?: readonly string[];
}

/** Привязка системного атрибута к типу процесса в каталоге (#557). */
export interface CatalogFieldBinding {
  fieldId: string;
  numberOnCreate?: boolean;
  defaultFormula?: unknown;
  /** UUID атрибутов, требуемых формулой `defaultFormula` (мягкий пропуск при отсутствии). */
  requiresFields?: readonly string[];
}

/** Конфигурация системного вида папки в каталоге (ADR-0021, #557):
 *  значения могут содержать плейсхолдеры `@type:` / `@template:` / `@field_number:`. */
export interface CatalogNodeKindDef {
  code: string;
  revision: number;
  form?: NodeKindForm;
  titleFormula?: string | null;
  indicators?: readonly unknown[];
  actions?: readonly unknown[];
}

/** Шаблон задачи системного типа (#436): `code` — ключ каталога, тело —
 *  `taskTemplateBodySchema` контракта (поля со значениями по умолчанию). */
export interface CatalogTemplate {
  code: string;
  name: string;
  title: TaskTemplateBody['title'];
  /** Описание создаваемой задачи (#463) — та же формула, что у названия. */
  description?: TaskTemplateBody['description'];
  fields?: TaskTemplateBody['fields'];
  assignee?: TaskTemplateBody['assignee'];
  deadline?: TaskTemplateBody['deadline'];
}

/** Стадия системного каталога. */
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

/** Сбор отметок кнопки (#434) — вход схемы `pressConfig`. */
export type CatalogPress = z.input<typeof pressConfigSchema>;

/** Переход системного каталога. */
export interface CatalogTransition {
  code: string;
  name: string;
  from: string | null;
  to: string;
  display: TransitionDisplay;
  intent?: WorkflowTransitionIntent;
  rules: Partial<WorkflowTransitionRules>;
  routeTo?: string;
  routeWhen?: 'creator_is_assignee' | 'approver_is_actor';
  form?: TransitionForm;
  press?: CatalogPress;
  steps?: CatalogStep[];
}

/** Маршрут системного каталога. */
export interface CatalogWorkflow {
  code: string;
  name: string;
  kind: 'task' | 'letter';
  revision: number;
  stages: CatalogStage[];
  transitions: CatalogTransition[];
  actions?: CatalogAction[];
  rules?: CatalogRule[];
}

/** Тип процесса системного каталога. */
export interface CatalogProcessType {
  code: string;
  name: string;
  category: 'task' | 'letter';
  direction?: 'incoming' | 'outgoing';
  icon: string;
  color: 'neutral' | 'info' | 'success' | 'warning' | 'danger';
  description: string;
  sortOrder: number;
  numbering?: { code: string; prefix: string; name: string };
  withoutProject?: boolean;
  folderKindName?: string;
  /** Если задано, тип разрешён только в перечисленных типах проектов (остальные попадут в `excludedProjectTypeIds`, #665). */
  allowedProjectTypeIds?: readonly string[];
  /** Закреплённые вкладки карточки по умолчанию (`config.defaultTabs`, #637). */
  defaultTabs?: readonly PinnedCardTab[];
  templates?: CatalogTemplate[];
  creationForm?: CreationForm;
  fieldBindings?: readonly CatalogFieldBinding[];
}

/** Системный сохранённый список (`saved_views`) для «засева один раз» (#638). */
export interface CatalogSavedViewDef {
  id: string;
  name: string;
  entity: ListEntity;
  typeId: string;
  /** Условия фильтра (могут содержать плейсхолдеры `@type:` / `@dict_item:`). */
  filter: readonly unknown[];
  sort?: readonly ListSort[];
  group?: ListGroup | null;
  totals?: readonly ListTotal[];
  columns: readonly ListViewColumn[];
}

/** Патч кнопок и действий системного маршрута типа проекта («засев один раз», #638). */
export interface CatalogProjectWorkflowPatch {
  workflowCode: string;
  revision: number;
  /** Обновление формы и шагов существующих переходов по `code`. */
  transitionPatches?: readonly {
    code: string;
    form?: TransitionForm;
    steps?: CatalogStep[];
  }[];
  /** Добавление/обновление действий без смены статуса на маршруте проекта. */
  actions?: readonly CatalogAction[];
}

/** Системный тип проекта для «засева один раз» в `CatalogBootstrap` (#638). */
export interface CatalogProjectTypeDef {
  code: string;
  revision: number;
  fieldIds?: readonly string[];
  form?: ProjectTypeForm;
  kindIds?: readonly string[] | null;
  /** Дерево папок (может содержать `@dict_item:`). */
  folderTree?: readonly unknown[] | null;
  roles?: ProjectTypeRoles;
  /** Схема работ (может содержать `@type:` / `@stage:` / `@action:` / `@field_number:`). */
  scheme?: unknown;
  defaultTabs?: readonly PinnedCardTab[];
}

/** Пост-функции каталога: явные (#55 `assign_number`) + route_if с целью по коду стадии. */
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
