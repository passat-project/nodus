import { systemMessageStrings } from '../i18n/ru-chat-system.js';
import { companyDate, DEFAULT_COMPANY_TIMEZONE } from '../time/company-time.js';
import type { SystemBlock, SystemFieldChangeItem } from './system-block.schemas.js';

/** Форматирует ISO-дату срока в короткий деловой вид «ДД.ММ ЧЧ:ММ» в текущем году
 *  или «ДД.ММ.ГГГГ ЧЧ:ММ» при другом годе по часовому поясу компании (#2078). */
function formatDeadlineRu(
  date: Date,
  timeZone: string = DEFAULT_COMPANY_TIMEZONE,
  now: Date = new Date(),
): string {
  const parts = new Intl.DateTimeFormat('ru-RU', {
    timeZone,
    year: 'numeric',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  const year = pick('year');
  const nowYear = companyDate(now, timeZone).slice(0, 4);
  const datePart =
    year !== nowYear
      ? `${pick('day')}.${pick('month')}.${year}`
      : `${pick('day')}.${pick('month')}`;
  return `${datePart} ${pick('hour')}:${pick('minute')}`;
}

/** Форматирует список имён с опциональным хвостом «и ещё N». */
function formatNameList(names: readonly string[], extraCount?: number): string {
  const joined = names.join(', ');
  if (extraCount && extraCount > 0) {
    return `${joined} ${systemMessageStrings.andMorePrefix} ${extraCount}`;
  }
  return joined;
}

/** Форматирует одно изменённое поле/атрибут для строки системного сообщения. */
function formatSingleField(item: SystemFieldChangeItem): string {
  const s = systemMessageStrings;
  const label = item.source === 'custom_field' ? `«${item.label}»` : item.label;
  if (item.from && item.to) {
    return `${label}: ${item.from} ${s.arrow} ${item.to}`;
  }
  if (item.to) {
    return `${s.entity.fieldSetPrefix} ${label}: ${item.to}`;
  }
  if (item.to === null) {
    return `${s.entity.fieldClearedPrefix} ${label}`;
  }
  return `${s.entity.fieldChangedPrefix} ${label.toLowerCase()}`;
}

/** Форматирует компактный фрагмент одного поля в составе пачки из нескольких полей. */
function formatCompactField(item: SystemFieldChangeItem): string {
  const s = systemMessageStrings;
  const label = `«${item.label}»`;
  if (item.from && item.to) return `${label} (${item.from} ${s.arrow} ${item.to})`;
  if (item.to) return `${label} (${item.to})`;
  if (item.to === null) return `${label} (снято)`;
  return label;
}

/**
 * Преобразует структурированный `SystemBlock` (или исторический `text` при
 * `block === null` / `event === 'legacy'`) в единую человекочитаемую строку.
 * Используется на бэкенде (fallback-текст для превью) и на фронтенде (лента,
 * список бесед, закреп).
 */
export function formatSystemBlockText(
  block: SystemBlock | null | undefined,
  fallbackText = '',
  now: Date = new Date(),
): string {
  if (!block || block.event === 'legacy') {
    return fallbackText.trim();
  }
  const s = systemMessageStrings;
  switch (block.event) {
    case 'chat_members_added': {
      const names = block.userNames ?? [];
      if (names.length === 0) return fallbackText.trim();
      const prefix =
        names.length === 1 && !block.extraCount ? s.chat.memberAddedOne : s.chat.membersAdded;
      return `${prefix}: ${formatNameList(names, block.extraCount)}`;
    }
    case 'chat_member_removed':
      return block.userName ? `${s.chat.memberRemoved}: ${block.userName}` : s.chat.memberRemoved;
    case 'chat_member_left':
      return s.chat.memberLeft;
    case 'chat_member_role_changed': {
      const prefix =
        block.role === 'owner'
          ? s.chat.roleOwnerAssigned
          : block.role === 'admin'
            ? s.chat.rolePromoted
            : s.chat.roleDemoted;
      return block.userName ? `${prefix}: ${block.userName}` : prefix;
    }
    case 'chat_renamed':
      return block.title ? `${s.chat.renamed} «${block.title}»` : s.chat.renamed;
    case 'chat_avatar_changed':
      return block.action === 'removed' ? s.chat.avatarRemoved : s.chat.avatarSet;
    case 'chat_message_pinned':
      return block.excerpt ? `${s.chat.messagePinned}: «${block.excerpt}»` : s.chat.messagePinned;
    case 'company_member_joined': {
      const name = block.userName ?? '';
      const meta = [block.positionName, block.departmentName].filter(Boolean).join(', ');
      if (!name) return s.chat.companyMemberJoined;
      return meta
        ? `${s.chat.companyMemberJoined}: ${name} (${meta})`
        : `${s.chat.companyMemberJoined}: ${name}`;
    }
    case 'stage_changed': {
      const head = block.automatic
        ? s.entity.automaticPrefix
        : block.transitionName || s.entity.statusChanged;
      const to = block.toStageName ?? '';
      const route = block.fromStageName ? `${block.fromStageName} ${s.arrow} ${to}` : to;
      return route ? `${head} · ${route}` : head;
    }
    case 'action_pressed': {
      const name = block.actionName ?? '';
      return block.stageName
        ? `${s.entity.actionPrefix}: ${name} · ${block.stageName}`
        : `${s.entity.actionPrefix}: ${name}`;
    }
    case 'fields_changed': {
      const items = block.items ?? [];
      if (items.length === 0) return fallbackText.trim();
      if (items.length === 1) return formatSingleField(items[0]!);
      return `${s.entity.fieldsChangedPrefix}: ${items.map(formatCompactField).join(', ')}`;
    }
    case 'assignee_changed': {
      const to = block.toName ?? '';
      return block.fromName
        ? `${s.entity.assigneeChanged}: ${block.fromName} ${s.arrow} ${to}`
        : `${s.entity.assigneeChanged}: ${to}`;
    }
    case 'participants_changed': {
      const names = formatNameList(block.userNames ?? [], block.extraCount);
      const roleSuffix = block.roleLabel ? ` (${block.roleLabel})` : '';
      if (block.action === 'joined') return `${names} · ${s.entity.participantJoined}`;
      if (block.action === 'left') return `${names} · ${s.entity.participantLeft}`;
      if (block.action === 'role_changed') {
        return `${s.entity.participantRoleChanged}: ${names}${roleSuffix}`;
      }
      const verb =
        block.action === 'removed' ? s.entity.participantRemoved : s.entity.participantAdded;
      return `${verb}: ${names}${roleSuffix}`;
    }
    case 'task_deadline_soon': {
      if (!block.deadline) return s.entity.taskDeadlineSoon;
      const parsed = new Date(block.deadline);
      const formatted = Number.isNaN(parsed.getTime())
        ? block.deadline
        : formatDeadlineRu(parsed, DEFAULT_COMPANY_TIMEZONE, now);
      return `${s.entity.taskDeadlineSoon} · ${s.entity.taskOverdueDeadline} ${formatted}`;
    }
    case 'task_overdue': {
      if (!block.deadline) return s.entity.taskOverdue;
      const parsed = new Date(block.deadline);
      const formatted = Number.isNaN(parsed.getTime())
        ? block.deadline
        : formatDeadlineRu(parsed, DEFAULT_COMPANY_TIMEZONE, now);
      return `${s.entity.taskOverdue} · ${s.entity.taskOverdueDeadline} ${formatted}`;
    }
    case 'task_result_set': {
      const prefix = block.targetMessageId
        ? s.entity.taskResultFromMessage
        : s.entity.taskResultSet;
      return block.excerpt ? `${prefix}: «${block.excerpt}»` : prefix;
    }
    case 'task_files_changed': {
      const files = block.files ?? [];
      const names = files.map((file) => file.name).join(', ');
      if (block.action === 'removed') {
        return names ? `${s.entity.taskFileRemoved}: ${names}` : s.entity.taskFileRemoved;
      }
      const prefix = files.length === 1 ? s.entity.taskFileAdded : s.entity.taskFilesAdded;
      return names ? `${prefix}: ${names}` : prefix;
    }
    case 'letter_lifecycle': {
      if (block.action === 'registered') {
        return block.regNumber
          ? `${s.entity.letterRegistered} · ${block.regNumber}`
          : s.entity.letterRegistered;
      }
      if (block.action === 'sent') {
        return block.regNumber
          ? `${s.entity.letterSent} · ${block.regNumber}`
          : s.entity.letterSent;
      }
      return s.entity.letterClosedUnregistered;
    }
    case 'letter_press': {
      const name = block.transitionName ?? '';
      return block.pressState === 'returned'
        ? `${name} · ${s.entity.letterPressReturned}`
        : `${name} · ${s.entity.letterPressSubmitted}`;
    }
    case 'project_archived':
      return block.archived ? s.entity.projectArchived : s.entity.projectRestored;
  }
}
