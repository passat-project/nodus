import { useMemo } from 'react';
import type { CustomFieldDefinition } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useCustomFieldDefinitions } from '../custom-fields/queries.js';
import { attributeFieldDefs } from './attribute-fields.js';
import type { FieldDef } from './use-view-fields.js';

/**
 * ЕДИНЫЙ реестр блоков карточки задачи на канбан-доске (стандарт владельца,
 * раунд 3): id — те, что читает общая BoardTaskCard; видимость — панель
 * настроек вида того же viewKey. Потребители: канбан «Задачи» (`tasks.kanban`)
 * и канбан карточки проекта (`projects.kanban` — там «Проект» по умолчанию
 * скрыт: доска открыта в контексте проекта).
 *
 * Контекстность атрибутов (#1426):
 * — в режиме «Все типы» (`typeId === undefined`) кастомные атрибуты не
 *   добавляются в реестр карточки (не захламляют панель видимости чужими полями);
 * — при выбранном конкретном типе (`typeId`) добавляются только атрибуты,
 *   привязанные к этому типу (`group: 'attributes'`, скрыты по умолчанию).
 *
 * `projectAvailable` — доступен ли модуль «Проекты»: при `false` поле «Проект»
 * не попадает в реестр карточки и в панель видимости.
 */
export function makeTaskCardFields({
  projectVisible = true,
  projectAvailable = true,
  typeId,
  definitions,
}: {
  /** Показывать ли «Проект» на карточке по умолчанию. */
  projectVisible?: boolean;
  /** Включён ли модуль «Проекты» для текущего пользователя. */
  projectAvailable?: boolean;
  /** Выбранный тип задач: `undefined` = «Все типы» (без кастомных атрибутов). */
  typeId?: string;
  definitions?: readonly CustomFieldDefinition[];
} = {}): FieldDef[] {
  const fields: FieldDef[] = [
    { id: 'parent', label: ui.tasks.subtaskOf, defaultVisible: true },
    { id: 'number', label: ui.tasks.fieldNumber, defaultVisible: true },
    { id: 'type', label: ui.tasks.fieldType, defaultVisible: true },
    { id: 'source', label: ui.tasks.fieldSource, defaultVisible: true },
    { id: 'deadline', label: ui.tasks.deadline, defaultVisible: true },
    // Приоритет (#730): в шапке карточки — крупным флажком у высокого и
    // срочного; «обычный»/«низкий» не печатаются (место в узкой колонке).
    { id: 'priority', label: ui.tasks.fieldPriority, defaultVisible: true },
  ];
  if (projectAvailable) {
    fields.push({ id: 'project', label: ui.tasks.project, defaultVisible: projectVisible });
  }
  fields.push(
    { id: 'checklist', label: ui.tasks.checklist, defaultVisible: true },
    { id: 'attachments', label: ui.tasks.cardAttachments, defaultVisible: true },
    { id: 'creator', label: ui.tasks.creator, defaultVisible: true },
    { id: 'assignee', label: ui.tasks.assignee, defaultVisible: true },
    { id: 'coexecutors', label: ui.tasks.participants, defaultVisible: true },
    { id: 'observers', label: ui.tasks.watchers, defaultVisible: true },
    { id: 'comments', label: ui.tasks.comments, defaultVisible: true },
    { id: 'spent', label: ui.tasks.colSpent, defaultVisible: true },
  );
  if (typeId) {
    fields.push(...attributeFieldDefs({ definitions, module: 'task', targetId: typeId }));
  }
  return fields;
}

/** Реестр блоков карточки канбана с контекстными атрибутами выбранного типа (#1426):
 *  определения грузятся из общего кэша query, реестр — мемо-производная. */
export function useTaskCardFields({
  projectVisible = true,
  projectAvailable = true,
  typeId,
}: {
  projectVisible?: boolean;
  projectAvailable?: boolean;
  typeId?: string;
} = {}): FieldDef[] {
  const { data } = useCustomFieldDefinitions('task');
  return useMemo(
    () => makeTaskCardFields({ projectVisible, projectAvailable, typeId, definitions: data }),
    [projectVisible, projectAvailable, typeId, data],
  );
}
