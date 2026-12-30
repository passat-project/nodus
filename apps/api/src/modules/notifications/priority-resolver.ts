import type { NotificationKind, NotificationPriority } from '@nodus/contracts';

/**
 * Резолвер приоритетов (ADR-0016 §3 → ADR-0017): чистая функция — каждое
 * правило покрыто unit-тестом. Вход — нормализованное событие chat.message_sent
 * + состав беседы; выход — адресаты с приоритетом и kind. Подавления mute/
 * DND/«открытый чат» — клиентские (контекст вкладки), сервер честно пишет
 * журнал. Отметка «Посмотреть позже» уведомления не подавляет (#1960). Ось kind («что случилось») и ось priority («насколько важно»)
 * независимы: важность решает таблица ниже, не смысл события.
 */

export interface ResolvedNotification {
  userId: string;
  priority: NotificationPriority;
  kind: NotificationKind;
}

export interface MessageEventInput {
  conversationType:
    'direct' | 'group' | 'project_channel' | 'project_chat' | 'project_node' | 'task' | 'letter';
  authorId: string;
  /** «Важное сообщение»: всем получателям urgent, mute не понижает. */
  urgent: boolean;
  /** Ответ в трэде — корень трэда; null — корневое сообщение ленты. */
  threadRootId: string | null;
  /** userId упомянутых (снапшот отправки, без автора — фильтр здесь). */
  mentionedUserIds: string[];
  /** Наблюдатели треда (author/replier/watcher/mentioned корня). */
  threadWatcherIds: string[];
  /** Автор сообщения, на которое сделан прямой ответ (`reply`); пробивает mute (#2021). */
  replyToAuthorId?: string | null;
  /** Состав беседы с флагами mute, временного mute и following (read-порт чата). */
  members: {
    userId: string;
    muted: boolean;
    mutedUntil?: string | null;
    following?: boolean;
  }[];
  /** Текущий момент времени для оценки `mutedUntil` (переопределяется в тестах). */
  now?: Date;
}

/** Проверяет, активно ли выключение уведомлений для участника беседы (постоянное или временное, #2021). */
export function isMemberEffectivelyMuted(
  member: { muted: boolean; mutedUntil?: string | null },
  now: Date = new Date(),
): boolean {
  if (member.muted) return true;
  if (!member.mutedUntil) return false;
  const untilMs = Date.parse(member.mutedUntil);
  return Number.isFinite(untilMs) && untilMs > now.getTime();
}

/**
 * Декларативная таблица kind → priority (вердикт владельца 02.10, ADR-0017;
 * дополнение #456: обычные сообщения групп/проектов/задач/писем/папок и посты
 * Канала → `medium`, чтобы отделять рабочие от фона `low`).
 */
export const KIND_PRIORITY: Record<NotificationKind, NotificationPriority> = {
  'urgent.message': 'urgent',
  'chat.direct_message': 'high',
  'chat.group_message': 'medium',
  'chat.task_message': 'medium',
  'chat.letter_message': 'medium',
  'chat.mention': 'high',
  // Обычный ответ в наблюдаемом треде — рабочий (medium), а не красный (#1677);
  // личное `@упоминание` внутри треда по-прежнему даёт `chat.mention` (high).
  'chat.thread_reply': 'medium',
  'chat.channel_post': 'medium',
  // Осознанная правка с колокольчиком (#1624): видима серым счётчиком и попапом
  // на ПК, но явно исключена из Web Push на телефон.
  'chat.message_edited': 'medium',
  // Реакция другого сотрудника на моё сообщение (#1845): управляемо категорией `reactions`
  // (по умолчанию bell=false, push=false); при включении всплывает спокойным medium-попапом.
  'chat.reaction': 'medium',
  'action.assignment': 'medium',
  'action.approval': 'medium',
  'action.deadline': 'medium',
  // Шаг ждёт решения: блокирует движение задачи, но не срочнее чата (В3 #433).
  'action.decision': 'medium',
  // Нужно сдать отметку сбора (#434): блокирует кворум, обычный приоритет.
  'action.press': 'medium',
  // Возврат результата отметки — участнику, обычный приоритет.
  'task.press_returned': 'medium',
  'task.press_blocked': 'high',
  'task.completed': 'medium',
  'task.returned': 'medium',
  // #378: утверждение — наравне с выполнением; отмена — фоновая, но не
  // мусорная (исполнитель теряет задачу).
  'task.awaiting_approval': 'medium',
  'task.cancelled': 'medium',
  // #1545: удаление задачи постановщиком — исполнитель теряет работу;
  // не мусорное, как отмена, но и не требующее мгновенной реакции.
  'task.deleted': 'medium',
  'task.rejected': 'medium',
  'task.approved': 'medium',
  // #996: перенос срока должен всплывать личным тостом, как личные сообщения
  // (указание владельца 24.11.2026), а не сводкой «Требуют внимания» —
  // high, не medium.
  'task.deadline_changed': 'high',
  // Напоминание за 1 рабочий день до срока (#1676): спокойно в колокольчик,
  // без громкого тоста и БЕЗ Web Push на телефон (WEB_PUSH_EXCLUDED_KINDS —
  // телефон является помощником для мессенджера, а не заменой десктопу).
  'task.deadline_soon': 'medium',
  // #440: мягкое уведомление о ручном добавлении наблюдателем в задачу/письмо —
  // пишется в журнал, видно в Центре уведомлений, без громкого тоста.
  'task.observer_added': 'low',
  'letter.observer_added': 'low',
  // #56 (Р8): почтовые события канцелярии — обычный приоритет у всех:
  // письмо пришло — Вике видно в журнале, порог — не срочный; отказы
  // (sync/send failed) — тоже medium: срочность покажет повтор отказа.
  'letter.arrived': 'medium',
  'mail.sync_failed': 'medium',
  'letter.send_failed': 'medium',
  // Шаг «Уведомить» (#634): системное сообщение по записи — обычный
  // приоритет, как поручение по ней; срочность настраивает не шаг.
  step_notice: 'medium',
  // Автоотключение правила (#448): настройка перестала работать — владельцу
  // нужно действие (журнал → исправить → включить), поэтому high.
  rule_disabled: 'high',
  // Передача хода по роли на новой стадии задачи (#1416) — рабочий шаг.
  'task.stage_action': 'medium',
  // Проект ждёт ручной кнопки руководства (#1416) — рабочий шаг.
  'project.action_required': 'medium',
  // Автоматическая смена стадии проекта по вехе схемы (#1416) — тихо к сведению.
  'project.stage_changed': 'low',
  // Мягкое уведомление администратора об объёме файлов сотрудника (#1238) — без срочности.
  'file.storage_notice': 'medium',
  // Календарь ресурсов (#470): новое/изменённое/отменённое бронирование для
  // ответственного и водителя — рабочее уведомление; запрос согласования и
  // отмена чужой брони другим человеком — личный высокий приоритет.
  'resource.booking_assigned_owner': 'medium',
  'resource.booking_approval_requested': 'high',
  'resource.booking_decision': 'medium',
  'resource.booking_cancelled_by_other': 'high',
  'resource.booking_return_due': 'medium',
  'calendar.invited': 'high',
  'calendar.event_updated': 'medium',
  'calendar.event_cancelled': 'high',
  'calendar.rsvp_changed': 'low',
  'calendar.reminder': 'high',
  'calendar.resource_detached': 'high',
  // Согласование отсутствий (#1485): срочные заявки, отказы и красные напоминания — high;
  // плановые заявки, одобрения и мягкие напоминания — medium.
  'absence.requested': 'medium',
  'absence.requested_urgent': 'high',
  'absence.approved': 'medium',
  'absence.rejected': 'high',
  'absence.reminder_hr': 'medium',
  'absence.reminder_urgent': 'high',
  'absence.reminder_employee': 'medium',
};

/** Приоритет kind при пересечении правил (urgent > mention > thread > direct > channel/group). */
function kindFor(
  input: MessageEventInput,
  userId: string,
  mentioned: Set<string>,
  threadWatchers: Set<string>,
): NotificationKind {
  if (input.urgent) return 'urgent.message';
  if (mentioned.has(userId)) return 'chat.mention';
  // Личный чат всегда сохраняет высокий приоритет — даже в треде (#1677).
  if (input.conversationType === 'direct') return 'chat.direct_message';
  if (threadWatchers.has(userId)) return 'chat.thread_reply';
  if (input.conversationType === 'project_channel') return 'chat.channel_post';
  if (input.conversationType === 'task') return 'chat.task_message';
  if (input.conversationType === 'letter') return 'chat.letter_message';
  return 'chat.group_message';
}

/**
 * Механики поверх таблицы:
 * 1. Автор события → skip (себя не уведомляем, B9).
 * 2. Отметка «Посмотреть позже» (`snoozed`) уведомления не подавляет (#1960).
 * 3. Ответ в трэде (канон раунда 3, #300) → получатели ТОЛЬКО наблюдатели
 *    трэда и @упомянутые; остальной состав беседы — мимо (счётчик трэда у
 *    не-наблюдателя и так 0). «Важное» меняет приоритет, не круг лиц.
 * 4. Папка проекта (`project_node`, #456 В3): участники с `following=false`
 *    не получают уведомлений, кроме `urgent` и личного `@упоминания`.
 * 5. urgent → получателям urgent (пробивает mute, B5).
 * 6. `@упоминания` и прямые ответы (`replyToAuthorId`) в групповых/рабочих беседах
 *    пробивают mute и получают приоритет `high` (#2021); обычные сообщения в
 *    замьюченной беседе понижаются до `low` (точка без числа).
 */
export function resolveMessageNotifications(input: MessageEventInput): ResolvedNotification[] {
  const mentioned = new Set(input.mentionedUserIds.filter((id) => id !== input.authorId));
  const threadWatchers = new Set(input.threadWatcherIds.filter((id) => id !== input.authorId));
  const now = input.now ?? new Date();

  const resolved = new Map<string, ResolvedNotification>();
  for (const member of input.members) {
    if (member.userId === input.authorId) continue;
    if (
      input.threadRootId !== null &&
      !threadWatchers.has(member.userId) &&
      !mentioned.has(member.userId)
    ) {
      continue;
    }
    if (
      input.conversationType === 'project_node' &&
      member.following === false &&
      !input.urgent &&
      !mentioned.has(member.userId)
    ) {
      continue;
    }
    const kind = kindFor(input, member.userId, mentioned, threadWatchers);
    const tablePriority = KIND_PRIORITY[kind];
    const isDirectReplyToMe =
      input.replyToAuthorId != null &&
      input.replyToAuthorId === member.userId &&
      input.conversationType !== 'direct';
    const basePriority: NotificationPriority =
      isDirectReplyToMe && tablePriority === 'medium' ? 'high' : tablePriority;
    const breaksMute = basePriority === 'urgent' || kind === 'chat.mention' || isDirectReplyToMe;
    const muted = isMemberEffectivelyMuted(member, now);
    const priority: NotificationPriority = muted && !breaksMute ? 'low' : basePriority;
    resolved.set(member.userId, { userId: member.userId, priority, kind });
  }
  return [...resolved.values()];
}
