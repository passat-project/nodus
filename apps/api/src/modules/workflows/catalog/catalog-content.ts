import {
  stepConditionSchema,
  workflowStepSchema,
  type TaskTemplateBody,
  type TransitionDisplay,
  type TransitionForm,
  type WorkflowRuleEvent,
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
