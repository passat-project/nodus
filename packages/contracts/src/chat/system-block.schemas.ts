import { z } from 'zod';

/**
 * Системный UUID-сентинел для событий без человека-инициатора (#733, #313):
 * просрочка задачи (`task.overdue`), автоматическая смена стадии по схеме,
 * системные правила. В БД `messages.author_id` NOT NULL, поэтому используется
 * единый нулевой UUID; UI не рисует для него человеческий аватар и карточку.
 */
export const CHAT_SYSTEM_AUTHOR_ID = '00000000-0000-0000-0000-000000000000';

/** Сущность-владелец системного события. */
export const systemEntityKindSchema = z.enum(['task', 'letter', 'project', 'node']);
export type SystemEntityKind = z.infer<typeof systemEntityKindSchema>;

/** Закрытый перечень типов системных событий (`kind: 'system'`, #733, #313). */
export const systemEventTypeSchema = z.enum([
  'legacy',
  'chat_members_added',
  'chat_member_removed',
  'chat_member_left',
  'chat_member_role_changed',
  'chat_renamed',
  'chat_avatar_changed',
  'chat_message_pinned',
  'company_member_joined',
  'stage_changed',
  'action_pressed',
  'fields_changed',
  'assignee_changed',
  'participants_changed',
  'task_deadline_soon',
  'task_overdue',
  'task_result_set',
  'task_files_changed',
  'letter_lifecycle',
  'letter_press',
  'project_archived',
]);
export type SystemEventType = z.infer<typeof systemEventTypeSchema>;

/** Ссылка на файл задачи внутри системной строки `task_files_changed` (#495).
 *  В БД хранятся только `fileId`, `name`, `mime`, `size`; `url`/`pdfUrl`
 *  подписываются на чтении в `MessageDtoMapper` (null — файл удалён). */
export const systemFileRefSchema = z.object({
  fileId: z.uuid(),
  name: z.string().min(1).max(200),
  mime: z.string().max(128).optional(),
  size: z.number().int().min(0).optional(),
  url: z.string().nullable().optional(),
  pdfUrl: z.string().nullable().optional(),
});
export type SystemFileRef = z.infer<typeof systemFileRefSchema>;

/** Один изменённый атрибут/поле в событии `fields_changed` (#733). */
export const systemFieldChangeItemSchema = z.object({
  /** Человекочитаемое название поля или кастомного атрибута («Крайний срок», «Шифр»). */
  label: z.string().min(1).max(120),
  /** Прежнее значение (если короткое и информативное); null/undefined — не показываем «было». */
  from: z.string().max(160).nullable().optional(),
  /** Новое значение (null — значение очищено/снято; undefined — факт изменения без значения). */
  to: z.string().max(160).nullable().optional(),
  /** Отличает системное поле сущности от кастомного атрибута. */
  source: z.enum(['field', 'custom_field']).optional(),
});
export type SystemFieldChangeItem = z.infer<typeof systemFieldChangeItemSchema>;

/**
 * Единая плоская схема блока системного сообщения (`kind: 'system'`, #733, #313):
 * сохраняет плоский `discriminatedUnion('kind', ...)` в `chatMessageBlockSchema`
 * без комбинаторного взрыва типов в TS, покрывает все 5 типов бесед и режим
 * `legacy` для перенесённых из Bitrix24 системных строк.
 */
export const systemBlockSchema = z.object({
  kind: z.literal('system'),
  event: systemEventTypeSchema,
  /** true — событие без человека-инициатора (просрочка, авто-веха, Bitrix24 «Система Nodus»). */
  systemActor: z.boolean().optional(),
  /** Сущность-источник для событий задач, писем, проектов и папок. */
  entity: systemEntityKindSchema.optional(),
  /** Список имён затронутых сотрудников (добавление/снятие участников, пачки). */
  userNames: z.array(z.string().min(1).max(120)).max(10).optional(),
  /** Одиночное имя сотрудника (исключение, смена роли). */
  userName: z.string().min(1).max(120).optional(),
  /** Сколько ещё сотрудников не поместилось в `userNames` («и ещё N»). */
  extraCount: z.number().int().min(0).optional(),
  /** Роль в групповом чате при `chat_member_role_changed`. */
  role: z.enum(['owner', 'admin', 'member']).optional(),
  /** Подпись роли участника сущности («соисполнитель», «наблюдатель», «ГИП»). */
  roleLabel: z.string().max(60).nullable().optional(),
  /** Новое название беседы (`chat_renamed`). */
  title: z.string().min(1).max(160).optional(),
  /** Прежнее название беседы (`chat_renamed`). */
  previousTitle: z.string().max(160).nullable().optional(),
  /** Поддействие события (аватар `set|removed`, участники, жизненный цикл письма). */
  action: z
    .enum([
      'set',
      'removed',
      'added',
      'joined',
      'left',
      'role_changed',
      'registered',
      'sent',
      'closed_unregistered',
    ])
    .optional(),
  /** ID целевого сообщения (`chat_message_pinned` или источник `task_result_set`) — клик прыгает к нему. */
  targetMessageId: z.uuid().optional(),
  /** ID записи результата задачи (`task_result_set`, #1848). */
  resultId: z.uuid().optional(),
  /** Краткий фрагмент текста (закреплённое сообщение или результат задачи). */
  excerpt: z.string().max(240).nullable().optional(),
  /** Название нажатой кнопки перехода или сбора отметок. */
  transitionName: z.string().max(60).nullable().optional(),
  /** Название действия без смены статуса (`action_pressed`). */
  actionName: z.string().max(60).optional(),
  /** Исходная стадия (`stage_changed`). */
  fromStageName: z.string().max(60).nullable().optional(),
  /** Целевая стадия (`stage_changed`). */
  toStageName: z.string().max(60).optional(),
  /** Текущая стадия (`action_pressed`). */
  stageName: z.string().max(60).nullable().optional(),
  /** true — смена стадии выполнена автоматикой (авто-веха схемы / правило). */
  automatic: z.boolean().optional(),
  /** Комментарий к переходу или действию. */
  comment: z.string().max(500).nullable().optional(),
  /** Причина правки закреплённого поля/состава (`lockReason`) или возврата. */
  lockReason: z.string().max(500).nullable().optional(),
  /** Изменённые поля и кастомные атрибуты (`fields_changed`). */
  items: z.array(systemFieldChangeItemSchema).max(20).optional(),
  /** Прежнее имя ответственного (`assignee_changed`). */
  fromName: z.string().max(120).nullable().optional(),
  /** Новое имя ответственного (`assignee_changed`). */
  toName: z.string().max(120).optional(),
  /** ISO-дата крайнего срока (`task_overdue` и `task_deadline_soon`). */
  deadline: z.iso.datetime().optional(),
  /** Регистрационный номер письма (`letter_lifecycle`). */
  regNumber: z.string().max(80).nullable().optional(),
  /** Состояние отметки сбора письма (`letter_press`). */
  pressState: z.enum(['submitted', 'returned']).optional(),
  /** Сколько сотрудников возвращено на доработку (`letter_press`). */
  returnCount: z.number().int().min(0).nullable().optional(),
  /** Признак архивации/восстановления проекта (`project_archived`). */
  archived: z.boolean().optional(),
  /** Затронутые файлы задачи (`task_files_changed`, #495): пачка до 20. */
  files: z.array(systemFileRefSchema).max(20).optional(),
  /** Должность нового сотрудника (`company_member_joined`, #1590). */
  positionName: z.string().max(160).nullable().optional(),
  /** Подразделение нового сотрудника (`company_member_joined`, #1590). */
  departmentName: z.string().max(160).nullable().optional(),
});
export type SystemBlock = z.infer<typeof systemBlockSchema>;

/**
 * Определяет, относится ли системное сообщение к событиям без человека-автора
 * (просрочка, авто-веха, перенесённые исторические строки Bitrix24 без блока).
 */
export function isSystemActorMessage(
  kind: string | undefined,
  block:
    | { kind?: string; event?: string; systemActor?: boolean; automatic?: boolean }
    | null
    | undefined,
  authorId: string | undefined,
): boolean {
  if (authorId === CHAT_SYSTEM_AUTHOR_ID) return true;
  if (kind !== 'system') return false;
  if (!block || block.kind !== 'system') return true;
  if (block.systemActor === true) return true;
  if (
    block.event === 'legacy' ||
    block.event === 'task_deadline_soon' ||
    block.event === 'task_overdue' ||
    block.event === 'company_member_joined'
  ) {
    return true;
  }
  if (block.event === 'stage_changed' && block.automatic === true) return true;
  return false;
}

/**
 * Системные события, которые в отличие от обычных логов учитываются в тихом бакете
 * `unread_quiet` (серая точка в списке без пушей и колокольчика, #1590).
 */
export function isQuietUnreadSystemBlock(
  block: { kind?: string; event?: string } | null | undefined,
): boolean {
  return block?.kind === 'system' && block.event === 'company_member_joined';
}
