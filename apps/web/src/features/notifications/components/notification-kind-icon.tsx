import type { NotificationKind } from '@nodus/contracts';
import {
  AlarmClock,
  AtSign,
  Ban,
  Bell,
  BellRing,
  CalendarCheck,
  CalendarCheck2,
  CalendarClock,
  CalendarPlus,
  CalendarSync,
  CalendarX,
  CalendarX2,
  CheckCheck,
  CircleAlert,
  CircleCheckBig,
  CircleX,
  ClipboardCheck,
  ClockAlert,
  Eye,
  FileCheck2,
  FolderKanban,
  GitBranch,
  HardDrive,
  Heart,
  KeyRound,
  ListTodo,
  Mail,
  MailWarning,
  MailX,
  MessageSquare,
  MessageSquareReply,
  PackageCheck,
  Plane,
  RotateCcw,
  Scale,
  ShieldAlert,
  Stamp,
  Trash2,
  Unlink,
  UserCheck,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@nodus/ui/lib/utils';

/** Семантическая палитра оформления иконки события из токенов темы «Инструмент». */
type KindTone =
  | 'danger'
  | 'warning'
  | 'orange'
  | 'success'
  | 'violet'
  | 'teal'
  | 'cyan'
  | 'primary'
  | 'info'
  | 'muted';

/** Описание визуального знака для конкретного типа уведомления. */
interface KindIconSpec {
  Icon: LucideIcon;
  tone: KindTone;
}

/** Классы мягкого круглого бейджа (используются только токены темы, без хардкода цветов). */
const BADGE_TONE_CLASS: Record<KindTone, string> = {
  danger: 'bg-danger-soft text-danger ring-danger/25',
  warning: 'bg-warning-soft text-warning ring-warning/25',
  orange: 'bg-tone-orange-soft text-tone-orange ring-tone-orange/25',
  success: 'bg-success-soft text-success ring-success/25',
  violet: 'bg-tone-violet-soft text-tone-violet ring-tone-violet/25',
  teal: 'bg-tone-teal-soft text-tone-teal ring-tone-teal/25',
  cyan: 'bg-tone-cyan-soft text-tone-cyan ring-tone-cyan/25',
  primary: 'bg-primary/12 text-primary ring-primary/25',
  info: 'bg-info-soft text-info ring-info/25',
  muted: 'bg-muted text-muted-foreground ring-border',
};

/** Классы компактной цветной иконки для строки причины, когда слева отображается аватар человека. */
const GLYPH_TONE_CLASS: Record<KindTone, string> = {
  danger: 'text-danger',
  warning: 'text-warning',
  orange: 'text-tone-orange',
  success: 'text-success',
  violet: 'text-tone-violet',
  teal: 'text-tone-teal',
  cyan: 'text-tone-cyan',
  primary: 'text-primary',
  info: 'text-info',
  muted: 'text-muted-foreground',
};

/** Полная таблица иконок и тонов по всем 42 типам уведомлений (#1626): заменяет заглушку «N». */
const KIND_ICON_SPEC: Record<NotificationKind, KindIconSpec> = {
  // Чаты и мессенджер
  'urgent.message': { Icon: Zap, tone: 'primary' },
  'chat.direct_message': { Icon: MessageSquare, tone: 'info' },
  'chat.group_message': { Icon: MessageSquare, tone: 'info' },
  'chat.task_message': { Icon: MessageSquare, tone: 'primary' },
  'chat.letter_message': { Icon: Mail, tone: 'teal' },
  'chat.mention': { Icon: AtSign, tone: 'violet' },
  'chat.thread_reply': { Icon: MessageSquareReply, tone: 'info' },
  'chat.channel_post': { Icon: MessageSquare, tone: 'teal' },
  'chat.message_edited': { Icon: MessageSquare, tone: 'muted' },
  'chat.reaction': { Icon: Heart, tone: 'danger' },

  // Сроки и действия задач
  'action.deadline': { Icon: ClockAlert, tone: 'danger' },
  'task.deadline_soon': { Icon: CalendarClock, tone: 'warning' },
  'task.deadline_changed': { Icon: CalendarClock, tone: 'orange' },
  'action.assignment': { Icon: UserCheck, tone: 'info' },
  'action.approval': { Icon: FileCheck2, tone: 'violet' },
  'action.decision': { Icon: Scale, tone: 'violet' },
  'action.press': { Icon: Stamp, tone: 'cyan' },
  'task.stage_action': { Icon: ListTodo, tone: 'primary' },
  'task.press_returned': { Icon: RotateCcw, tone: 'warning' },
  'task.press_blocked': { Icon: ShieldAlert, tone: 'orange' },
  'task.completed': { Icon: CircleCheckBig, tone: 'success' },
  'task.returned': { Icon: RotateCcw, tone: 'warning' },
  'task.awaiting_approval': { Icon: FileCheck2, tone: 'violet' },
  'task.approved': { Icon: CircleCheckBig, tone: 'success' },
  'task.rejected': { Icon: CircleX, tone: 'danger' },
  'task.cancelled': { Icon: Ban, tone: 'muted' },
  'task.deleted': { Icon: Trash2, tone: 'danger' },
  'task.observer_added': { Icon: Eye, tone: 'muted' },

  // Корреспонденция и почта
  'letter.arrived': { Icon: Mail, tone: 'info' },
  'letter.observer_added': { Icon: Eye, tone: 'muted' },
  'mail.sync_failed': { Icon: MailWarning, tone: 'danger' },
  'letter.send_failed': { Icon: MailX, tone: 'danger' },

  // Процессы, проекты и хранилище
  step_notice: { Icon: Bell, tone: 'teal' },
  rule_disabled: { Icon: CircleAlert, tone: 'danger' },
  'project.action_required': { Icon: FolderKanban, tone: 'primary' },
  'project.stage_changed': { Icon: GitBranch, tone: 'teal' },
  'file.storage_notice': { Icon: HardDrive, tone: 'warning' },

  // Ресурсы и бронирования
  'resource.booking_assigned_owner': { Icon: KeyRound, tone: 'info' },
  'resource.booking_approval_requested': { Icon: ClipboardCheck, tone: 'violet' },
  'resource.booking_decision': { Icon: CheckCheck, tone: 'success' },
  'resource.booking_cancelled_by_other': { Icon: CalendarX2, tone: 'danger' },
  'resource.booking_return_due': { Icon: PackageCheck, tone: 'orange' },

  // Календарь и встречи
  'calendar.invited': { Icon: CalendarPlus, tone: 'primary' },
  'calendar.event_updated': { Icon: CalendarSync, tone: 'info' },
  'calendar.event_cancelled': { Icon: CalendarX2, tone: 'danger' },
  'calendar.rsvp_changed': { Icon: CalendarCheck2, tone: 'teal' },
  'calendar.reminder': { Icon: BellRing, tone: 'orange' },
  'calendar.resource_detached': { Icon: Unlink, tone: 'warning' },

  // Отсутствия сотрудников
  'absence.requested': { Icon: Plane, tone: 'info' },
  'absence.requested_urgent': { Icon: AlarmClock, tone: 'danger' },
  'absence.approved': { Icon: CalendarCheck, tone: 'success' },
  'absence.rejected': { Icon: CalendarX, tone: 'danger' },
  'absence.reminder_hr': { Icon: CalendarClock, tone: 'orange' },
  'absence.reminder_urgent': { Icon: AlarmClock, tone: 'danger' },
  'absence.reminder_employee': { Icon: CalendarClock, tone: 'warning' },
};

/**
 * Круглая смысловая иконка вида события (#1110, #1238, #1626): используется вместо
 * безликого аватара-заглушки «N» для всех автоматических и системных уведомлений.
 */
export function NotificationKindIcon({
  kind,
  className = 'size-9',
}: {
  kind: NotificationKind;
  className?: string;
}) {
  const { Icon, tone } = KIND_ICON_SPEC[kind];
  return (
    <span
      aria-hidden
      data-kind-icon={kind}
      className={cn(
        'flex shrink-0 items-center justify-center rounded-full ring-1',
        BADGE_TONE_CLASS[tone],
        className,
      )}
    >
      <Icon className="size-1/2" strokeWidth={1.75} />
    </span>
  );
}

/**
 * Миниатюрная иконка типа события для строки причины, когда левый слот занят аватаром
 * живого автора — помогает глазами отличить перенос срока, поручение, письмо или встречу.
 */
export function NotificationKindGlyph({
  kind,
  className,
}: {
  kind: NotificationKind;
  className?: string;
}) {
  const { Icon, tone } = KIND_ICON_SPEC[kind];
  return (
    <Icon
      aria-hidden
      className={cn('size-[0.8rem] shrink-0', GLYPH_TONE_CLASS[tone], className)}
      strokeWidth={1.85}
    />
  );
}
