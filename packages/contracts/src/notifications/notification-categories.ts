import { z } from 'zod';

/**
 * Категории уведомлений (#2021, #1845): 8 фиксированных смысловых групп,
 * каждая из которых однозначно покрывает свой непересекающийся набор событий.
 *
 * - `urgent` — срочные сообщения с молнией: всегда включены в колокольчике,
 *   в пушах и на панели задач, пользователь не может их отключить.
 * - Остальные 7 категорий имеют независимые переключатели `bell` (колокольчик),
 *   `push` (всплывающие попапы ПК, веб-тосты и Web Push на телефон) и
 *   `taskbar` (значок на панели задач Windows, в системном трее и на вкладке браузера, #2081).
 */
export const notificationCategorySchema = z.enum([
  'urgent',
  'direct',
  'mentions',
  'reactions',
  'groups',
  'entity_chats',
  'tasks',
  'work_other',
]);
export type NotificationCategory = z.infer<typeof notificationCategorySchema>;

/** Настраиваемые пользователем категории (все, кроме невыключаемого `urgent`). */
export const configurableNotificationCategorySchema = z.enum([
  'direct',
  'mentions',
  'reactions',
  'groups',
  'entity_chats',
  'tasks',
  'work_other',
]);
export type ConfigurableNotificationCategory = z.infer<
  typeof configurableNotificationCategorySchema
>;

/** Порядок отображения категорий в панели настроек уведомлений. */
export const CONFIGURABLE_NOTIFICATION_CATEGORIES: readonly ConfigurableNotificationCategory[] = [
  'direct',
  'mentions',
  'reactions',
  'groups',
  'entity_chats',
  'tasks',
  'work_other',
] as const;

/** Переключатели доставки для одной категории: колокольчик, пуши (ПК + телефон) и панель задач/трей (#2081). */
export const notificationCategoryRuleSchema = z.object({
  /** Показывать в счётчике и ленте «Новые» колокольчика. */
  bell: z.boolean(),
  /** Доставлять всплывающие уведомления (десктоп-попапы, веб-тосты, Web Push). */
  push: z.boolean(),
  /** Учитывать в счётчике на панели задач Windows, в системном трее и на вкладке браузера. */
  taskbar: z.boolean(),
});
export type NotificationCategoryRule = z.infer<typeof notificationCategoryRuleSchema>;

/** Частичный патч правил одной категории. */
export const notificationCategoryRulePatchSchema = z.object({
  bell: z.boolean().optional(),
  push: z.boolean().optional(),
  taskbar: z.boolean().optional(),
});
export type NotificationCategoryRulePatch = z.infer<typeof notificationCategoryRulePatchSchema>;

/** Полная матрица настроек 7 настраиваемых категорий пользователя. */
export const notificationCategoriesSettingsSchema = z.object({
  direct: notificationCategoryRuleSchema,
  mentions: notificationCategoryRuleSchema,
  reactions: notificationCategoryRuleSchema,
  groups: notificationCategoryRuleSchema,
  entity_chats: notificationCategoryRuleSchema,
  tasks: notificationCategoryRuleSchema,
  work_other: notificationCategoryRuleSchema,
});
export type NotificationCategoriesSettings = z.infer<typeof notificationCategoriesSettingsSchema>;

/** Частичный патч матрицы категорий: обновляются только переданные ключи. */
export const notificationCategoriesPatchSchema = z.object({
  direct: notificationCategoryRulePatchSchema.optional(),
  mentions: notificationCategoryRulePatchSchema.optional(),
  reactions: notificationCategoryRulePatchSchema.optional(),
  groups: notificationCategoryRulePatchSchema.optional(),
  entity_chats: notificationCategoryRulePatchSchema.optional(),
  tasks: notificationCategoryRulePatchSchema.optional(),
  work_other: notificationCategoryRulePatchSchema.optional(),
});
export type NotificationCategoriesPatch = z.infer<typeof notificationCategoriesPatchSchema>;

/**
 * Умные настройки категорий по умолчанию (#2021, #1845, #2081):
 * - Личные сообщения и групповые чаты/каналы живут в Мессенджере и не засоряют
 *   колокольчик (`bell: false`), но присылают пуши (`push: true`) и видны на
 *   панели задач (`taskbar: true`).
 * - Упоминания/ветки и чаты задач/писем включены во всех трёх каналах —
 *   это оперативные сообщения, которые прочитываются за 10–15 секунд.
 * - Реакции по умолчанию тихие во всех каналах (opt-in); сердечко в списке
 *   чатов работает всегда.
 * - Задачи и прочие рабочие события (письма, календарь, отсутствия) включены в
 *   колокольчике и пушах, а на панели задач по умолчанию выключены, чтобы не
 *   перегружать значок Windows и оставлять его легко обнуляемым.
 */
export const DEFAULT_NOTIFICATION_CATEGORIES: NotificationCategoriesSettings = {
  direct: { bell: false, push: true, taskbar: true },
  mentions: { bell: true, push: true, taskbar: true },
  reactions: { bell: false, push: false, taskbar: false },
  groups: { bell: false, push: true, taskbar: true },
  entity_chats: { bell: true, push: true, taskbar: true },
  tasks: { bell: true, push: true, taskbar: false },
  work_other: { bell: true, push: true, taskbar: false },
};

/** Сливает частичный или устаревший JSON из БД с актуальными дефолтами категорий. */
export function mergeNotificationCategories(
  raw: unknown,
  base: NotificationCategoriesSettings = DEFAULT_NOTIFICATION_CATEGORIES,
): NotificationCategoriesSettings {
  const input =
    raw && typeof raw === 'object'
      ? (raw as Record<string, unknown>)
      : ({} as Record<string, unknown>);
  const out = {} as NotificationCategoriesSettings;
  for (const key of CONFIGURABLE_NOTIFICATION_CATEGORIES) {
    const def = base[key];
    const item = input[key];
    const obj = item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
    out[key] = {
      bell: typeof obj?.bell === 'boolean' ? obj.bell : def.bell,
      push: typeof obj?.push === 'boolean' ? obj.push : def.push,
      taskbar: typeof obj?.taskbar === 'boolean' ? obj.taskbar : def.taskbar,
    };
  }
  return out;
}

/** Все 8 категорий уведомлений в порядке отображения (включая невыключаемую `urgent`). */
export const ALL_NOTIFICATION_CATEGORIES: readonly NotificationCategory[] = [
  'urgent',
  ...CONFIGURABLE_NOTIFICATION_CATEGORIES,
] as const;

/** Виды уведомлений категории «Упоминания и ветки». */
const MENTION_KINDS = new Set<string>(['chat.mention', 'chat.thread_reply', 'chat.message_edited']);
/** Виды уведомлений категории «Группы, чаты проектов и каналы». */
const GROUP_CHAT_KINDS = new Set<string>(['chat.group_message', 'chat.channel_post']);
/** Виды уведомлений категории «Чаты задач и писем». */
const ENTITY_CHAT_KINDS = new Set<string>(['chat.task_message', 'chat.letter_message']);
/** Смешанные виды (бывают и у задач, и у писем): различаются по `sourceType === 'letter'`. */
const LETTER_OR_TASK_KINDS = new Set<string>([
  'action.press',
  'task.press_returned',
  'step_notice',
]);
/** Виды уведомлений категории «Задачи, сроки и согласования». */
const TASK_WORK_KINDS = new Set<string>([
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
]);

/**
 * Определяет единственную категорию для любого события журнала по его `kind`,
 * `sourceType` (для общих шагов маршрута) и `priority` (#2021):
 * прямой ответ (`reply`) на сообщение пользователя в группе/канале/чате задачи
 * или письма приходит с `priority = 'high'` и относится к категории `mentions`.
 */
export function notificationCategoryOf(
  kind: string,
  sourceType?: string | null,
  priority?: string | null,
): NotificationCategory {
  if (kind === 'urgent.message') return 'urgent';
  if (kind === 'chat.direct_message') return 'direct';
  if (kind === 'chat.reaction') return 'reactions';
  if (MENTION_KINDS.has(kind)) return 'mentions';
  if (GROUP_CHAT_KINDS.has(kind)) {
    return priority === 'high' ? 'mentions' : 'groups';
  }
  if (ENTITY_CHAT_KINDS.has(kind)) {
    return priority === 'high' ? 'mentions' : 'entity_chats';
  }
  if (LETTER_OR_TASK_KINDS.has(kind)) {
    return sourceType === 'letter' ? 'work_other' : 'tasks';
  }
  if (TASK_WORK_KINDS.has(kind)) return 'tasks';
  return 'work_other';
}

/**
 * Определяет категорию живого чатового сообщения (`chat.message_sent`)
 * без обращения к журналу (используется десктоп-гейтом живых попапов).
 * Порядок согласован с серверным `priority-resolver.ts` (#2021):
 * `urgent` > `@упоминание` > `direct` (цитата в личке остаётся `direct`) >
 * прямой `reply` / тред в групповых и рабочих беседах > `entity_chats` > `groups`.
 */
export function chatMessageNotificationCategory(params: {
  conversationType?: string | null;
  urgent?: boolean;
  mentionedMe?: boolean;
  isReplyToMe?: boolean;
  threadRootId?: string | null;
}): NotificationCategory {
  if (params.urgent) return 'urgent';
  if (params.mentionedMe) return 'mentions';
  if (params.conversationType === 'direct') return 'direct';
  if (params.isReplyToMe || params.threadRootId != null) return 'mentions';
  if (params.conversationType === 'task' || params.conversationType === 'letter') {
    return 'entity_chats';
  }
  return 'groups';
}

/** Проверяет, включена ли категория в колокольчике (`urgent` включён всегда). */
export function isNotificationCategoryBellEnabled(
  categories: NotificationCategoriesSettings | undefined,
  category: NotificationCategory,
): boolean {
  if (category === 'urgent') return true;
  const resolved = categories ?? DEFAULT_NOTIFICATION_CATEGORIES;
  return resolved[category].bell;
}

/** Проверяет, включены ли пуши (ПК + телефон) для категории (`urgent` включён всегда). */
export function isNotificationCategoryPushEnabled(
  categories: NotificationCategoriesSettings | undefined,
  category: NotificationCategory,
): boolean {
  if (category === 'urgent') return true;
  const resolved = categories ?? DEFAULT_NOTIFICATION_CATEGORIES;
  return resolved[category].push;
}

/** Проверяет, включена ли категория для значка панели задач, трея и вкладки (`urgent` включён всегда, #2081). */
export function isNotificationCategoryTaskbarEnabled(
  categories: NotificationCategoriesSettings | undefined,
  category: NotificationCategory,
): boolean {
  if (category === 'urgent') return true;
  const resolved = categories ?? DEFAULT_NOTIFICATION_CATEGORIES;
  return resolved[category].taskbar;
}

/** Проверяет, активен ли временный режим концентрации («Пауза») на момент `at`. */
export function isNotificationPaused(
  pauseUntil: string | Date | null | undefined,
  at: Date = new Date(),
): boolean {
  if (!pauseUntil) return false;
  const ms = pauseUntil instanceof Date ? pauseUntil.getTime() : Date.parse(pauseUntil);
  return Number.isFinite(ms) && ms > at.getTime();
}
