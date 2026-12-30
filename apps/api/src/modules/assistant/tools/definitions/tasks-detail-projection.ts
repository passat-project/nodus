import type { TaskDetail, TaskListItem } from '@nodus/contracts';

import {
  asArray,
  asRecord,
  asTyped,
  clip,
  date,
  dateTime,
  entityLink,
  finalize,
  isOverdue,
  nameOf,
  str,
} from '../projections.js';
import type { ToolResult } from '../tool-definition.js';

/**
 * Компактная проекция карточки задачи для `tasks.get` (#892, #1855, #1924 W2-06-5):
 * вынесена из `tasks.tools.ts` по I5 (≤ 300 строк), чтобы показать родителя,
 * видимые подзадачи и пункты чек-листа с UUID.
 */
export function projectTaskDetail(data: TaskDetail): ToolResult {
  const task = asTyped<TaskDetail>(data);
  if (!task || !task.id || !task.title) return { text: 'Задача не найдена или недоступна' };
  const stage = task.stage;
  const checklist = asArray(task.checklist).filter(
    (item) => typeof item === 'object' && item !== null,
  );
  const done = checklist.filter((item) => Boolean(asRecord(item)?.done)).length;
  const subtasks = asArray(task.subtasks)
    .map((raw) => asTyped<TaskListItem>(raw))
    .filter((item): item is TaskListItem => Boolean(item?.id && item.title));
  const lines = [
    `№${task.number ?? '—'} «${task.title}» (id ${task.id})`,
    `Стадия: «${stage?.name ?? '—'}»${stage?.outcome ? ' — завершена' : ''}`,
    `Срок: ${task.deadline ? `${date(task.deadline)}${isOverdue(task.deadline) && !stage?.outcome ? ' (просрочено)' : ''}` : 'не задан'}`,
    `Исполнитель: ${task.assignee?.displayName ?? 'не назначен'}`,
    `Постановщик: ${task.creator?.displayName ?? '—'}`,
    ...(task.parentId
      ? [
          `Родительская задача: №${task.parentNumber ?? '—'} «${task.parentTitle ?? '—'}» (id ${task.parentId})`,
        ]
      : []),
    `Участники: ${
      asArray(task.participants)
        .map((raw) => nameOf(asRecord(raw)))
        .filter(Boolean)
        .join(', ') || 'нет'
    }`,
    `Трудозатраты: ${task.spentMinutes ?? 0} мин${task.plannedMinutes ? ` из ${task.plannedMinutes} план` : ''}`,
    checklist.length > 0 ? `Чек-лист: ${done} из ${checklist.length}` : 'Чек-лист: нет',
    // Пункты чек-листа с UUID — нужны для `tasks.checklist_update` (#1924 W2-06-5).
    ...checklist.slice(0, 20).map((raw) => {
      const rec = asRecord(raw);
      const itemId = str(rec?.id);
      const text = clip(str(rec?.text) ?? '—', 160);
      const mark = rec?.done ? '[x]' : '[ ]';
      return `  ${mark} ${text}${itemId ? ` (id ${itemId})` : ''}`;
    }),
    ...(checklist.length > 20 ? [`  … ещё пунктов чек-листа: ${checklist.length - 20}`] : []),
    // Видимые дочерние подзадачи прямо в карточке (#1855).
    subtasks.length > 0 ? `Подзадачи: ${subtasks.length}` : 'Подзадачи: нет',
    ...subtasks.slice(0, 20).map((sub) => {
      const subStage = sub.stage?.name ?? '—';
      const subAssignee = sub.assignee?.displayName ?? 'не назначен';
      return `  — №${sub.number ?? '—'} «${sub.title}», стадия «${subStage}», исполнитель ${subAssignee} (id ${sub.id})`;
    }),
    ...(subtasks.length > 20
      ? [
          `  … ещё подзадач: ${subtasks.length - 20} (полный список — tasks.list с parentId ${task.id})`,
        ]
      : []),
    `Создана: ${dateTime(task.createdAt) ?? '—'}`,
    task.description ? `Описание: ${clip(task.description, 600)}` : 'Описание: пусто',
  ];
  return {
    text: finalize(lines.join('\n')),
    entity: entityLink('task', task.id, `№${task.number ?? ''} ${task.title}`.trim()),
  };
}
