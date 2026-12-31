import { Prisma } from '../../generated/prisma/client.js';
import type { NotificationCategoriesSettings } from '@nodus/contracts';

/** Виды уведомлений категории «Упоминания и ветки». */
const MENTION_KINDS = ['chat.mention', 'chat.thread_reply', 'chat.message_edited'] as const;
/** Виды уведомлений категории «Группы, чаты проектов и каналы». */
const GROUP_KINDS = ['chat.group_message', 'chat.channel_post'] as const;
/** Виды уведомлений категории «Чаты задач и писем». */
const ENTITY_CHAT_KINDS = ['chat.task_message', 'chat.letter_message'] as const;
/** Чисто задачные/проектные виды (всегда категория `tasks`). */
const PURE_TASK_KINDS = [
  'action.assignment',
  'action.approval',
  'action.deadline',
  'action.decision',
  'task.press_blocked',
  'task.completed',
  'task.returned',
  'task.awaiting_approval',
  'task.cancelled',
  'task.deleted',
  'task.rejected',
  'task.approved',
  'task.deadline_changed',
  'task.deadline_soon',
  'task.observer_added',
  'task.stage_action',
  'project.action_required',
  'project.stage_changed',
  'rule_disabled',
] as const;
/** Смешанные виды, принадлежащие `work_other` при `source_type = 'letter'` и `tasks` иначе. */
const SHARED_LETTER_TASK_KINDS = ['action.press', 'task.press_returned', 'step_notice'] as const;
/** Виды, всегда относящиеся к `work_other`. */
const PURE_WORK_OTHER_KINDS = [
  'letter.observer_added',
  'letter.arrived',
  'mail.sync_failed',
  'letter.send_failed',
  'file.storage_notice',
  'resource.booking_assigned_owner',
  'resource.booking_approval_requested',
  'resource.booking_decision',
  'resource.booking_cancelled_by_other',
  'resource.booking_return_due',
  'calendar.invited',
  'calendar.event_updated',
  'calendar.event_cancelled',
  'calendar.rsvp_changed',
  'calendar.reminder',
  'calendar.resource_detached',
  'absence.requested',
  'absence.requested_urgent',
  'absence.approved',
  'absence.rejected',
  'absence.reminder_hr',
  'absence.reminder_urgent',
  'absence.reminder_employee',
] as const;

/** SQL-предикат для подсчёта точного числа уведомлений вкладки «Задачи» (`summary.tasks`, #2021). */
export const TASK_CATEGORY_SQL = Prisma.sql`(
  kind = ANY(${[...PURE_TASK_KINDS]}::text[])
  OR (kind = ANY(${[...SHARED_LETTER_TASK_KINDS]}::text[]) AND source_type <> 'letter')
)`;

/** Канал отображения счётчика в матрице категорий (#2021, #2081). */
export type NotificationCounterChannel = 'bell' | 'taskbar';

/**
 * Строит SQL-условие видимости строк для выбранного канала (`bell` — колокольчик,
 * `taskbar` — значок панели задач, трея и вкладки) на основе персональной матрицы
 * категорий пользователя (#2021, #2081).
 * `urgent.message` не исключается никогда. Прямые ответы (`reply`) на сообщения пользователя
 * в групповых/канальных/задачных/письменных чатах имеют `priority = 'high'` и управляются
 * категорией `mentions`, согласованно с `notificationCategoryOf` и `NotificationDeliveryGate`.
 */
export function buildCategoryVisibilityWhere(
  categories: NotificationCategoriesSettings | undefined,
  channel: NotificationCounterChannel,
): Prisma.Sql {
  if (!categories) return Prisma.sql`TRUE`;

  const on = (key: keyof NotificationCategoriesSettings): boolean => categories[key][channel];
  const excludedKinds: string[] = [];
  const clauses: Prisma.Sql[] = [];

  if (!on('direct')) excludedKinds.push('chat.direct_message');
  if (!on('mentions')) excludedKinds.push(...MENTION_KINDS);
  if (!on('reactions')) excludedKinds.push('chat.reaction');
  if (!on('tasks')) excludedKinds.push(...PURE_TASK_KINDS);
  if (!on('work_other')) excludedKinds.push(...PURE_WORK_OTHER_KINDS);

  // Группы/каналы: обычные сообщения управляются `groups`, а прямые `reply` (`priority = 'high'`) — `mentions`.
  if (!on('groups') && !on('mentions')) {
    excludedKinds.push(...GROUP_KINDS);
  } else if (!on('groups')) {
    clauses.push(Prisma.sql`NOT (kind = ANY(${[...GROUP_KINDS]}::text[]) AND priority <> 'high')`);
  } else if (!on('mentions')) {
    clauses.push(Prisma.sql`NOT (kind = ANY(${[...GROUP_KINDS]}::text[]) AND priority = 'high')`);
  }

  // Чаты задач/писем: обычные сообщения управляются `entity_chats`, а прямые `reply` (`priority = 'high'`) — `mentions`.
  if (!on('entity_chats') && !on('mentions')) {
    excludedKinds.push(...ENTITY_CHAT_KINDS);
  } else if (!on('entity_chats')) {
    clauses.push(
      Prisma.sql`NOT (kind = ANY(${[...ENTITY_CHAT_KINDS]}::text[]) AND priority <> 'high')`,
    );
  } else if (!on('mentions')) {
    clauses.push(
      Prisma.sql`NOT (kind = ANY(${[...ENTITY_CHAT_KINDS]}::text[]) AND priority = 'high')`,
    );
  }

  if (!on('tasks') && !on('work_other')) {
    excludedKinds.push(...SHARED_LETTER_TASK_KINDS);
  } else if (!on('tasks')) {
    clauses.push(
      Prisma.sql`NOT (kind = ANY(${[...SHARED_LETTER_TASK_KINDS]}::text[]) AND source_type <> 'letter')`,
    );
  } else if (!on('work_other')) {
    clauses.push(
      Prisma.sql`NOT (kind = ANY(${[...SHARED_LETTER_TASK_KINDS]}::text[]) AND source_type = 'letter')`,
    );
  }

  if (excludedKinds.length > 0) {
    clauses.unshift(Prisma.sql`NOT (kind = ANY(${excludedKinds}::text[]))`);
  }

  if (clauses.length === 0) return Prisma.sql`TRUE`;
  return Prisma.sql`(${Prisma.join(clauses, ' AND ')})`;
}

/** SQL-условие видимости строк в колокольчике (`list` для `filter !== 'all'` и `summary`, #2021). */
export function buildBellVisibilityWhere(
  categories: NotificationCategoriesSettings | undefined,
): Prisma.Sql {
  return buildCategoryVisibilityWhere(categories, 'bell');
}

/** SQL-условие видимости строк для счётчика панели задач, трея и вкладки (`summary.taskbar`, #2081). */
export function buildTaskbarVisibilityWhere(
  categories: NotificationCategoriesSettings | undefined,
): Prisma.Sql {
  return buildCategoryVisibilityWhere(categories, 'taskbar');
}
