import {
  ALL_NOTIFICATION_CATEGORIES,
  notificationCategoryOf,
  notificationKindSchema,
  ui,
  type NotificationCategory,
  type NotificationKind,
} from '@nodus/contracts';

/** Полный список типов событий из контракта: новые `kind` подхватываются автоматически. */
export const ALL_NOTIFICATION_KINDS: readonly NotificationKind[] = notificationKindSchema.options;

/** Распределение всех `NotificationKind` по категориям контракта для конструктора вкладок (#2072). */
export const KINDS_BY_CATEGORY: Record<NotificationCategory, readonly NotificationKind[]> =
  ALL_NOTIFICATION_CATEGORIES.reduce(
    (acc, category) => {
      acc[category] = ALL_NOTIFICATION_KINDS.filter(
        (kind) => notificationCategoryOf(kind) === category,
      );
      return acc;
    },
    {} as Record<NotificationCategory, readonly NotificationKind[]>,
  );

/** Подгруппа типов событий внутри крупной категории («Задачи» или «Письма, календарь, ресурсы и отсутствия»). */
export interface EventSubgroup {
  id: string;
  label: string;
  kinds: readonly NotificationKind[];
}

/** Идентификаторы подгрупп внутри `tasks`, требующих срочного действия или связанных со сроками. */
const TASK_ACTION_KINDS = new Set<NotificationKind>([
  'action.assignment',
  'action.approval',
  'action.deadline',
  'action.decision',
  'action.press',
  'task.stage_action',
  'task.awaiting_approval',
  'task.press_returned',
  'task.press_blocked',
  'task.deadline_soon',
  'task.deadline_changed',
]);

/** Идентификаторы подгруппы «Проекты и автоматизация» внутри категории `tasks`. */
const PROJECT_AND_RULE_KINDS = new Set<NotificationKind>([
  'project.action_required',
  'project.stage_changed',
  'rule_disabled',
]);

/**
 * Разбивает объёмные категории (`tasks` и `work_other`) на понятные тематические
 * подгруппы с сохранением 100% покрытия всех `NotificationKind` категории (#2072).
 * Короткие категории (1–3 типа) возвращают `null` — их события выводятся плоским списком.
 */
export function getCategorySubgroups(category: NotificationCategory): EventSubgroup[] | null {
  const categoryKinds = KINDS_BY_CATEGORY[category];
  if (category === 'tasks') {
    const actions: NotificationKind[] = [];
    const lifecycle: NotificationKind[] = [];
    const projectsAndRules: NotificationKind[] = [];
    for (const kind of categoryKinds) {
      if (TASK_ACTION_KINDS.has(kind)) actions.push(kind);
      else if (PROJECT_AND_RULE_KINDS.has(kind)) projectsAndRules.push(kind);
      else lifecycle.push(kind);
    }
    return [
      { id: 'taskActions', label: ui.notifications.tabsSubgroupLabels.taskActions, kinds: actions },
      {
        id: 'taskLifecycle',
        label: ui.notifications.tabsSubgroupLabels.taskLifecycle,
        kinds: lifecycle,
      },
      {
        id: 'projectsAndRules',
        label: ui.notifications.tabsSubgroupLabels.projectsAndRules,
        kinds: projectsAndRules,
      },
    ].filter((group) => group.kinds.length > 0);
  }

  if (category === 'work_other') {
    const letters: NotificationKind[] = [];
    const calendar: NotificationKind[] = [];
    const resources: NotificationKind[] = [];
    const absences: NotificationKind[] = [];
    const storage: NotificationKind[] = [];
    for (const kind of categoryKinds) {
      if (kind.startsWith('letter.') || kind.startsWith('mail.')) letters.push(kind);
      else if (kind.startsWith('calendar.')) calendar.push(kind);
      else if (kind.startsWith('resource.')) resources.push(kind);
      else if (kind.startsWith('absence.')) absences.push(kind);
      else storage.push(kind);
    }
    return [
      { id: 'letters', label: ui.notifications.tabsSubgroupLabels.letters, kinds: letters },
      { id: 'calendar', label: ui.notifications.tabsSubgroupLabels.calendar, kinds: calendar },
      { id: 'resources', label: ui.notifications.tabsSubgroupLabels.resources, kinds: resources },
      { id: 'absences', label: ui.notifications.tabsSubgroupLabels.absences, kinds: absences },
      { id: 'storage', label: ui.notifications.tabsSubgroupLabels.storage, kinds: storage },
    ].filter((group) => group.kinds.length > 0);
  }

  return null;
}

/** Элемент поисковой выдачи по всем типам событий с привязкой к категории. */
export interface SearchableEventKind {
  kind: NotificationKind;
  title: string;
  category: NotificationCategory;
  categoryLabel: string;
}

/** Плоский индекс всех событий для умного поиска по названию и категории. */
export const SEARCHABLE_EVENT_KINDS: readonly SearchableEventKind[] = ALL_NOTIFICATION_KINDS.map(
  (kind) => {
    const category = notificationCategoryOf(kind);
    return {
      kind,
      title: ui.notifications.kindTitles[kind],
      category,
      categoryLabel: ui.notifications.categoryLabels[category],
    };
  },
);
