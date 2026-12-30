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

/**
 * Строит SQL-условие видимости строк в колокольчике (`list` для `filter !== 'all'` и `summary`)
 * на основе персональной матрицы категорий пользователя (#2021).
 * `urgent.message` не исключается никогда. Прямые ответы (`reply`) на сообщения пользователя
 * в групповых/канальных/задачных/письменных чатах имеют `priority = 'high'` и управляются
 * категорией `mentions`, согласованно с `notificationCategoryOf` и `NotificationDeliveryGate`.
 */
export function buildBellVisibilityWhere(
  categories: NotificationCategoriesSettings | undefined,
): Prisma.Sql {
  if (!categories) return Prisma.sql`TRUE`;

  const excludedKinds: string[] = [];
  const clauses: Prisma.Sql[] = [];

  if (!categories.direct.bell) excludedKinds.push('chat.direct_message');
  if (!categories.mentions.bell) excludedKinds.push(...MENTION_KINDS);
  if (!categories.reactions.bell) excludedKinds.push('chat.reaction');
  if (!categories.tasks.bell) excludedKinds.push(...PURE_TASK_KINDS);
  if (!categories.work_other.bell) excludedKinds.push(...PURE_WORK_OTHER_KINDS);

  // Группы/каналы: обычные сообщения управляются `groups`, а прямые `reply` (`priority = 'high'`) — `mentions`.
  if (!categories.groups.bell && !categories.mentions.bell) {
    excludedKinds.push(...GROUP_KINDS);
  } else if (!categories.groups.bell) {
    clauses.push(Prisma.sql`NOT (kind = ANY(${[...GROUP_KINDS]}::text[]) AND priority <> 'high')`);
  } else if (!categories.mentions.bell) {
    clauses.push(Prisma.sql`NOT (kind = ANY(${[...GROUP_KINDS]}::text[]) AND priority = 'high')`);
  }

  // Чаты задач/писем: обычные сообщения управляются `entity_chats`, а прямые `reply` (`priority = 'high'`) — `mentions`.
  if (!categories.entity_chats.bell && !categories.mentions.bell) {
    excludedKinds.push(...ENTITY_CHAT_KINDS);
  } else if (!categories.entity_chats.bell) {
    clauses.push(
      Prisma.sql`NOT (kind = ANY(${[...ENTITY_CHAT_KINDS]}::text[]) AND priority <> 'high')`,
    );
  } else if (!categories.mentions.bell) {
    clauses.push(
      Prisma.sql`NOT (kind = ANY(${[...ENTITY_CHAT_KINDS]}::text[]) AND priority = 'high')`,
    );
  }

  if (!categories.tasks.bell && !categories.work_other.bell) {
    excludedKinds.push(...SHARED_LETTER_TASK_KINDS);
  } else if (!categories.tasks.bell) {
    clauses.push(
      Prisma.sql`NOT (kind = ANY(${[...SHARED_LETTER_TASK_KINDS]}::text[]) AND source_type <> 'letter')`,
    );
  } else if (!categories.work_other.bell) {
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
