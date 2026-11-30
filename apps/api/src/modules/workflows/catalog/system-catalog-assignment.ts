import type { CatalogProcessType, CatalogWorkflow } from './system-catalog.js';

/**
 * Системный тип задачи «Поручение» (#463, рецепт `core-recipes.md`
 * «Поручение»): поручение по письму — обычная задача, которую создаёт шаг
 * «Создать задачи по шаблону» из маршрута входящего письма (`create_tasks`
 * с шаблоном `@template:task.assignment/assignment`).
 *
 * Маршрут — как у «Стандартной» (исполнитель сдаёт итог, постановщик
 * утверждает): собирается из того же документа, своего набора статусов и
 * кнопок у типа нет. Шаблон: название — тема письма, описание — текст
 * резолюции письма, срок — срок письма, исполнитель — выбирают в окне.
 */

/** Тип задачи «Поручение»: в библиотеке после работ Вашурова (#467). */
export const ASSIGNMENT_PROCESS_TYPE: CatalogProcessType = {
  code: 'task.assignment',
  name: 'Поручение',
  category: 'task',
  icon: 'clipboard-check',
  color: 'info',
  description: 'Поручение по письму: исполнитель сдаёт итог, постановщик утверждает',
  sortOrder: 4,
  templates: [
    {
      code: 'assignment',
      name: 'Поручение',
      // Формулы считаются по записи-источнику — по письму (#632).
      title: { kind: 'system', source: { kind: 'self' }, entity: 'letter', key: 'subject' },
      // Описание поручения — текст резолюции письма (#463): то же системное
      // поле источника, что у названия.
      description: {
        kind: 'system',
        source: { kind: 'self' },
        entity: 'letter',
        key: 'resolution',
      },
      deadline: {
        kind: 'formula',
        formula: { kind: 'system', source: { kind: 'self' }, entity: 'letter', key: 'deadline' },
      },
      assignee: { kind: 'ask' },
    },
  ],
};

/** Тип «Поручение» с маршрутом «Стандартной» (документ берётся целиком —
 *  правка стандартного маршрута переносится и сюда). */
export function buildAssignmentCatalog(
  standard: CatalogWorkflow,
): readonly { type: CatalogProcessType; workflow: CatalogWorkflow }[] {
  return [
    {
      type: ASSIGNMENT_PROCESS_TYPE,
      workflow: { ...standard, code: 'task.assignment', name: 'Поручение' },
    },
  ];
}
