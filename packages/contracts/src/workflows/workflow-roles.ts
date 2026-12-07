import { z } from 'zod';

import type { ProcessCategory } from './process-type.schemas.js';

/**
 * Роли актора относительно сущности процесса (вход условий переходов и прав).
 * Словарь ролей задаёт адаптер категории (ADR-0024, #856): у задачи — постановщик/
 * ответственный/соисполнитель/наблюдатель, у письма — регистратор/адресат/
 * исполнитель письма/расписавший/автор/участник обсуждения/наблюдатель/
 * получатель ознакомления (#463), у проекта — руководитель/помощник/участник/
 * наблюдатель (#856). Вынесено из `workflow.schemas.ts`, чтобы схемы сбора
 * отметок (#434) могли ссылаться на роли без цикла импортов.
 */
export const workflowActorRoleSchema = z.enum([
  'creator',
  'assignee',
  'coexecutor',
  'observer',
  'registrar',
  'addressee',
  'executor',
  'resolver',
  'author',
  'participant',
  /** Получатель ознакомления письма (#463): жмёт «Ознакомлен». */
  'reader',
  /** Роли проекта (#856): руководитель и помощник руководителя проекта. */
  'manager',
  'assistant',
]);
export type WorkflowActorRole = z.infer<typeof workflowActorRoleSchema>;

/** Словарь ролей по категории типа (Р6, #856): редактор предлагает только свои
 *  роли, проверка документа ловит чужие (`role_not_in_category`). */
export const WORKFLOW_ROLES_BY_CATEGORY = {
  task: ['creator', 'assignee', 'coexecutor', 'observer'],
  letter: [
    'registrar',
    'addressee',
    'executor',
    'resolver',
    'author',
    'participant',
    'observer',
    'reader',
  ],
  project: ['manager', 'assistant', 'participant', 'observer'],
} as const satisfies Record<ProcessCategory, readonly WorkflowActorRole[]>;
