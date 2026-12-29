import type { Notification, NotificationKind, NotificationSource } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

/** Входные поля уведомления (подходит и для списка Центра, и для тоста/ридера/десктоп-попапа). */
export interface PresentableNotification {
  kind: NotificationKind;
  sourceType?: NotificationSource;
  preview: string | null;
  subjectTitle?: string | null;
  conversationTitle: string | null;
  actorName: string | null;
}

/** Тип источника чат-уведомления для визуального различия лички, группы, канала, треда, чата задачи/письма (#2021). */
export type ChatNotificationSourceKind =
  'direct' | 'group' | 'channel' | 'thread' | 'task' | 'letter';

/** Результат подготовки карточки уведомления для отображения в 2–3 строках (#1626, #2021). */
export interface NotificationPresentation {
  /** 'chat' (сверху автор → сообщение → источник) или 'entity' (название объекта → причина). */
  layout: 'chat' | 'entity';
  /** Верхняя строка: название задачи/письма/встречи/проекта или имя автора в чате. */
  title: string;
  /** Нижняя строка: подробная причина события или текст сообщения. */
  reason: string;
  /** Контекст «где» (название беседы/задачи/письма для групповых бесед/тредов). */
  context: string | null;
  /** Явный тип источника чат-уведомления с подписью (отличает личное сообщение от группы, канала и чата задачи). */
  chatSource?: { kind: ChatNotificationSourceKind; label: string };
}

/** Регулярное выражение для удаления технического кода задачи «ПП-12345 · » из превью. */
const TASK_CODE_PREFIX_RE = /^ПП-\d+\s*(?:·\s*)?/;

/** Авто-префиксы календаря, которые ранее дублировали заголовок события. */
const CALENDAR_PREFIX_RE =
  /^(?:Приглашение на встречу|Встреча изменена|Встреча отменена|Скоро начнётся|Придёт|Возможно|Не сможет|Ресурс освобождён(?:\s*\([^)]*\))?):\s*/;

/** Стрип кода задачи «ПП-…» в начале строки. */
function stripTaskCode(text: string): string {
  return text.replace(TASK_CODE_PREFIX_RE, '').trim();
}

/** Добавляет имя инициатора к причине, если действие сделал живой человек и имя ещё не указано. */
function withActor(reason: string, actorName: string | null): string {
  if (!actorName) return reason;
  return reason.includes(actorName) ? reason : `${reason} · ${actorName}`;
}

/** Запасной заголовок объекта по типу источника, если название сущности не пришло с бэка. */
function fallbackEntityTitle(
  sourceType: NotificationSource | undefined,
  kind: NotificationKind,
): string {
  switch (sourceType) {
    case 'task':
      return ui.notifications.defaultTaskTitle;
    case 'letter':
      return ui.notifications.defaultLetterTitle;
    case 'project':
      return ui.notifications.defaultProjectTitle;
    case 'calendar_event':
      return ui.notifications.defaultMeetingTitle;
    case 'resource_booking':
      return ui.notifications.defaultResourceTitle;
    case 'absence':
      return ui.notifications.defaultAbsenceTitle;
    case 'workflow':
      return ui.notifications.defaultWorkflowTitle;
    case 'mail':
      return ui.notifications.defaultMailTitle;
    case 'storage':
      return ui.notifications.defaultStorageTitle;
    default:
      return ui.notifications.kindTitles[kind];
  }
}

/** Разбирает строковый формат задач (используется и для новых полей, и для legacy-строк БД). */
function formatTaskEntity(
  kind: NotificationKind,
  rawPreview: string,
  subjectTitle: string | null | undefined,
  actorName: string | null,
): { title: string; reason: string } {
  const cleanPreview = stripTaskCode(rawPreview);
  if (subjectTitle && subjectTitle.trim()) {
    const title = stripTaskCode(subjectTitle);
    const reason = cleanPreview || ui.notifications.reasonByKind[kind];
    return { title, reason: withActor(reason, actorName) };
  }

  // Разбор переноса/снятия срока: «Название · до 20.12.2026 18:00 · Причина»
  if (kind === 'task.deadline_changed') {
    const parts = cleanPreview
      .split(' · ')
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length >= 2) {
      const [taskTitle, ...details] = parts;
      const base = `${ui.notifications.deadlineChangedPrefix} ${details.join(' · ')}`;
      return { title: taskTitle!, reason: withActor(base, actorName) };
    }
  }

  // Разбор просрочки срока: «Название · до 14.12.2026 18:00» или просто «Название»
  if (kind === 'action.deadline') {
    const parts = cleanPreview
      .split(' · ')
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length >= 2) {
      const [taskTitle, ...details] = parts;
      const detail = details.join(' · ');
      const reason = detail.startsWith('до ')
        ? `${ui.notifications.reasonByKind[kind]} · ${ui.notifications.deadlineWasPrefix} ${detail.slice(3)}`
        : `${ui.notifications.reasonByKind[kind]} · ${detail}`;
      return { title: taskTitle!, reason };
    }
    return {
      title: cleanPreview || ui.notifications.defaultTaskTitle,
      reason: ui.notifications.reasonByKind[kind],
    };
  }

  // Разбор блокировки сбора отметок: «Название · Все сдали, мешает: …»
  if (kind === 'task.press_blocked') {
    const marker = ' · Все сдали, мешает: ';
    const idx = cleanPreview.indexOf(marker);
    if (idx !== -1) {
      const taskTitle = cleanPreview.slice(0, idx).trim();
      const reasons = cleanPreview.slice(idx + marker.length).trim();
      return {
        title: taskTitle || ui.notifications.defaultTaskTitle,
        reason: `${ui.notifications.reasonByKind[kind]}: ${reasons}`,
      };
    }
  }

  const title = cleanPreview || ui.notifications.defaultTaskTitle;
  return { title, reason: withActor(ui.notifications.reasonByKind[kind], actorName) };
}

/** Разбирает события календаря, убирая повторяющиеся префиксы из старых строк превью. */
function formatCalendarEntity(
  kind: NotificationKind,
  rawPreview: string,
  subjectTitle: string | null | undefined,
  actorName: string | null,
): { title: string; reason: string } {
  if (subjectTitle && subjectTitle.trim()) {
    const reason = rawPreview.trim() || ui.notifications.reasonByKind[kind];
    return { title: subjectTitle.trim(), reason: withActor(reason, actorName) };
  }

  const stripped = rawPreview.replace(CALENDAR_PREFIX_RE, '').trim();
  const [meetingTitle, ...rest] = stripped
    .split(' · ')
    .map((p) => p.trim())
    .filter(Boolean);
  const title = meetingTitle || ui.notifications.defaultMeetingTitle;

  let baseReason = ui.notifications.reasonByKind[kind];
  if (kind === 'calendar.rsvp_changed') {
    const rsvpPrefix = rawPreview.match(/^(Придёт|Возможно|Не сможет):/)?.[1];
    if (rsvpPrefix) baseReason = `${ui.notifications.rsvpReplyPrefix} ${rsvpPrefix.toLowerCase()}`;
  }
  if (kind === 'calendar.resource_detached') {
    const resourceMatch = rawPreview.match(/^Ресурс освобождён\s*\(([^)]+)\):/);
    if (resourceMatch?.[1]) {
      baseReason = `${ui.notifications.resourceDetachedPrefix} «${resourceMatch[1]}»`;
    }
  }
  const extra = rest.length > 0 ? `${baseReason} · ${rest.join(' · ')}` : baseReason;
  return { title, reason: withActor(extra, actorName) };
}

/** Разбирает письма, проекты, бронирования, отсутствия и системные уведомления. */
function formatOtherEntity(item: PresentableNotification): { title: string; reason: string } {
  const rawPreview = (item.preview ?? '').trim();
  if (item.subjectTitle && item.subjectTitle.trim()) {
    const reason = rawPreview || ui.notifications.reasonByKind[item.kind];
    return { title: item.subjectTitle.trim(), reason: withActor(reason, item.actorName) };
  }

  // Проекты: «Название проекта · Стадия»
  if (item.sourceType === 'project') {
    const [projectName, ...stageParts] = rawPreview
      .split(' · ')
      .map((p) => p.trim())
      .filter(Boolean);
    const title = projectName || ui.notifications.defaultProjectTitle;
    const stageSuffix = stageParts.length > 0 ? ` «${stageParts.join(' · ')}»` : '';
    const base = `${ui.notifications.reasonByKind[item.kind]}${stageSuffix}`;
    return { title, reason: withActor(base, item.actorName) };
  }

  // Письма: у входящего письма и наблюдателя в preview — тема, у шага/сбора — текст действия
  if (item.sourceType === 'letter') {
    if (item.kind === 'letter.arrived' || item.kind === 'letter.observer_added') {
      const title = rawPreview || ui.notifications.defaultLetterTitle;
      return { title, reason: withActor(ui.notifications.reasonByKind[item.kind], item.actorName) };
    }
    return {
      title: ui.notifications.kindTitles[item.kind],
      reason: withActor(rawPreview || ui.notifications.reasonByKind[item.kind], item.actorName),
    };
  }

  // Бронирования ресурсов: «Ресурс · Тема · Подробности»
  if (item.sourceType === 'resource_booking') {
    const parts = rawPreview
      .split(' · ')
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length >= 2) {
      const [resourceOrSubject, ...details] = parts;
      return {
        title: resourceOrSubject!,
        reason: withActor(
          `${ui.notifications.reasonByKind[item.kind]} · ${details.join(' · ')}`,
          item.actorName,
        ),
      };
    }
    return {
      title: rawPreview || ui.notifications.defaultResourceTitle,
      reason: withActor(ui.notifications.reasonByKind[item.kind], item.actorName),
    };
  }

  // Отсутствия: «Сотрудник: Тип, период · комментарий»
  if (item.sourceType === 'absence') {
    const [head, ...rest] = rawPreview
      .split(' · ')
      .map((p) => p.trim())
      .filter(Boolean);
    const title = head || ui.notifications.defaultAbsenceTitle;
    const extra =
      rest.length > 0
        ? `${ui.notifications.reasonByKind[item.kind]} · ${rest.join(' · ')}`
        : ui.notifications.reasonByKind[item.kind];
    return { title, reason: withActor(extra, item.actorName) };
  }

  // Системные без сущности (rule_disabled, mail.sync_failed, file.storage_notice, workflow)
  const title =
    ui.notifications.kindTitles[item.kind] || fallbackEntityTitle(item.sourceType, item.kind);
  const reason = rawPreview || ui.notifications.reasonByKind[item.kind];
  return { title, reason: withActor(reason, item.actorName) };
}

/** Определяет тип и подпись источника чат-уведомления (личка, группа, канал, ветка, чат задачи/письма, #2021). */
function resolveChatSource(
  kind: NotificationKind,
  conversationTitle: string | null,
): { kind: ChatNotificationSourceKind; label: string } {
  switch (kind) {
    case 'chat.direct_message':
      return { kind: 'direct', label: ui.notifications.chatSourceDirect };
    case 'chat.task_message':
      return { kind: 'task', label: ui.notifications.chatSourceTaskChat };
    case 'chat.letter_message':
      return { kind: 'letter', label: ui.notifications.chatSourceLetterChat };
    case 'chat.channel_post':
      return { kind: 'channel', label: ui.notifications.chatSourceChannel };
    case 'chat.thread_reply':
      return { kind: 'thread', label: ui.notifications.chatSourceThread };
    case 'chat.group_message':
      return { kind: 'group', label: ui.notifications.chatSourceGroup };
    default:
      return conversationTitle
        ? { kind: 'group', label: ui.notifications.chatSourceGroup }
        : { kind: 'direct', label: ui.notifications.chatSourceDirect };
  }
}

/** Преобразует запись уведомления в чистую структуру для 2-строчной карточки (Центр, тост, ридер). */
export function presentNotification(item: PresentableNotification): NotificationPresentation {
  const isChat =
    item.sourceType === 'conversation' ||
    item.sourceType === 'message' ||
    item.kind === 'urgent.message' ||
    item.kind.startsWith('chat.');

  if (isChat) {
    const rawText = (item.preview ?? '').trim();
    const title = item.actorName ?? ui.notifications.kindTitles[item.kind];
    let reason = rawText || ui.notifications.reasonByKind[item.kind];
    if (rawText) {
      if (item.kind === 'chat.mention' && !rawText.startsWith(ui.notifications.chatMentionPrefix)) {
        reason = `${ui.notifications.chatMentionPrefix} ${rawText}`;
      } else if (
        item.kind === 'chat.thread_reply' &&
        !rawText.startsWith(ui.notifications.chatThreadReplyPrefix)
      ) {
        reason = `${ui.notifications.chatThreadReplyPrefix} ${rawText}`;
      } else if (
        item.kind === 'chat.message_edited' &&
        !rawText.startsWith(ui.notifications.chatEditedPrefix)
      ) {
        reason = `${ui.notifications.chatEditedPrefix} ${rawText}`;
      }
    }
    const conversationTitle = item.conversationTitle?.trim() || null;
    return {
      layout: 'chat',
      title,
      reason,
      context: conversationTitle,
      chatSource: resolveChatSource(item.kind, conversationTitle),
    };
  }

  const rawPreview = (item.preview ?? '').trim();
  const formatted =
    item.sourceType === 'task'
      ? formatTaskEntity(item.kind, rawPreview, item.subjectTitle, item.actorName)
      : item.sourceType === 'calendar_event'
        ? formatCalendarEntity(item.kind, rawPreview, item.subjectTitle, item.actorName)
        : formatOtherEntity(item);

  return {
    layout: 'entity',
    title: formatted.title,
    reason: formatted.reason,
    context: null,
  };
}

/** Удобный адаптер для объекта `Notification` из ленты Центра. */
export function presentFeedNotification(item: Notification): NotificationPresentation {
  return presentNotification({
    kind: item.kind,
    sourceType: item.sourceType,
    preview: item.preview,
    subjectTitle: item.subjectTitle,
    conversationTitle: item.conversationTitle,
    actorName: item.actor?.displayName ?? null,
  });
}
