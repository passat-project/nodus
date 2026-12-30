import {
  notificationCategoryOf,
  ui,
  type Notification,
  type NotificationKind,
  type NotificationPriority,
  type NotificationSummary,
} from '@nodus/contracts';

/**
 * Модель вкладок ленты уведомлений (#189, #1511, Slack-паттерн): системные вкладки
 * (Все — защищённая; Срочные; Важные; Упоминания) + кастомные вкладки-фильтры
 * пользователя (оси kind и priority независимы, ADR-0017). Правила защиты:
 * «Все» нельзя скрыть, удалить и ей нет ПКМ-меню; системные можно только
 * скрыть; кастомные — переименовать/удалить. Чистые функции — unit-покрыты.
 */

export const SYSTEM_TAB_IDS = ['all', 'tasks', 'task_chats', 'mentions', 'urgent', 'high'] as const;
export type SystemTabId = (typeof SYSTEM_TAB_IDS)[number];

/** Вкладка «Все» — единственная незакрываемая и всегда первая (спека #189, #2072). */
export const PROTECTED_TAB: SystemTabId = 'all';

/** Перемещаемые и скрываемые системные вкладки в порядке по умолчанию. */
export const MOVABLE_SYSTEM_TAB_IDS = [
  'tasks',
  'task_chats',
  'mentions',
  'urgent',
  'high',
] as const;
export type MovableSystemTabId = (typeof MOVABLE_SYSTEM_TAB_IDS)[number];

export interface CustomFeedTab {
  id: string;
  name: string;
  /** Пусто = любой тип события. */
  kinds: NotificationKind[];
  /** Пусто = любой приоритет. */
  priorities: NotificationPriority[];
}

export interface FeedTab {
  id: string;
  label: string;
  system: SystemTabId | null;
  match: (n: Notification) => boolean;
}

/** Элемент поповера управления вкладками: единый упорядоченный список системных (кроме «Все») и своих вкладок (#2072). */
export interface ManagedTabEntry {
  id: string;
  label: string;
  system: MovableSystemTabId | null;
  visible: boolean;
  customTab: CustomFeedTab | null;
}

const SYSTEM_MATCHERS: Record<SystemTabId, (n: Notification) => boolean> = {
  all: () => true,
  tasks: (n) => notificationCategoryOf(n.kind, n.sourceType) === 'tasks',
  task_chats: (n) => n.kind === 'chat.task_message',
  mentions: (n) => n.kind === 'chat.mention',
  urgent: (n) => n.priority === 'urgent',
  high: (n) => n.priority === 'high',
};

const SYSTEM_LABELS: Record<SystemTabId, string> = {
  all: ui.notifications.pillAll,
  tasks: ui.notifications.pillTasks,
  task_chats: ui.notifications.pillTaskChats,
  mentions: ui.notifications.pillMentions,
  urgent: ui.notifications.pillUrgent,
  high: ui.notifications.pillHigh,
};

export function isSystemTabId(id: string): id is SystemTabId {
  return (SYSTEM_TAB_IDS as readonly string[]).includes(id);
}

/** Проверяет, что идентификатор относится к скрываемой/перемещаемой системной вкладке (не «Все»). */
export function isMovableSystemTabId(id: string): id is MovableSystemTabId {
  return (MOVABLE_SYSTEM_TAB_IDS as readonly string[]).includes(id);
}

/** Кастомный фильтр: обе оси независимы, пустой список оси = «любой». */
export function matchesCustomTab(tab: CustomFeedTab, n: Notification): boolean {
  const kindOk = tab.kinds.length === 0 || tab.kinds.includes(n.kind);
  const priorityOk = tab.priorities.length === 0 || tab.priorities.includes(n.priority);
  return kindOk && priorityOk;
}

/**
 * Возвращает полный упорядоченный список всех перемещаемых вкладок (системных кроме «Все»
 * и кастомных) для панели управления и расчёта полосы вкладок (#2072).
 * Сохраняет пользовательский `order`, отбрасывает удалённые/дублирующиеся ID и
 * аккуратно дописывает новые вкладки в конец в дефолтном порядке.
 */
export function resolveOrderedTabEntries(
  custom: readonly CustomFeedTab[],
  hiddenSystem: readonly string[],
  order: readonly string[] = [],
): ManagedTabEntry[] {
  const hidden = new Set(
    hiddenSystem.filter((id): id is SystemTabId => isSystemTabId(id) && id !== PROTECTED_TAB),
  );
  const customById = new Map(custom.map((t) => [t.id, t]));
  const defaultIds: string[] = [...MOVABLE_SYSTEM_TAB_IDS, ...custom.map((t) => t.id)];
  const allowed = new Set(defaultIds);

  const orderedIds: string[] = [];
  const seen = new Set<string>();
  for (const id of order) {
    if (id === PROTECTED_TAB || !allowed.has(id) || seen.has(id)) continue;
    seen.add(id);
    orderedIds.push(id);
  }
  for (const id of defaultIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    orderedIds.push(id);
  }

  return orderedIds.map((id): ManagedTabEntry => {
    if (isMovableSystemTabId(id)) {
      return {
        id,
        label: SYSTEM_LABELS[id],
        system: id,
        visible: !hidden.has(id),
        customTab: null,
      };
    }
    const customTab = customById.get(id)!;
    return {
      id: customTab.id,
      label: customTab.name,
      system: null,
      visible: true,
      customTab,
    };
  });
}

/** Видимые вкладки: «Все» всегда первая, затем видимые системные и кастомные в порядке `order`. */
export function resolveTabs(
  custom: CustomFeedTab[],
  hiddenSystem: string[],
  order: readonly string[] = [],
): FeedTab[] {
  const allTab: FeedTab = {
    id: PROTECTED_TAB,
    label: SYSTEM_LABELS[PROTECTED_TAB],
    system: PROTECTED_TAB,
    match: SYSTEM_MATCHERS[PROTECTED_TAB],
  };
  const rest: FeedTab[] = resolveOrderedTabEntries(custom, hiddenSystem, order)
    .filter((entry) => entry.visible)
    .map((entry) =>
      entry.system !== null
        ? {
            id: entry.id,
            label: entry.label,
            system: entry.system,
            match: SYSTEM_MATCHERS[entry.system],
          }
        : {
            id: entry.id,
            label: entry.label,
            system: null,
            match: (n: Notification) => matchesCustomTab(entry.customTab!, n),
          },
    );
  return [allTab, ...rest];
}

/** Активная вкладка после удаления/скрытия — «Все» (всегда доступна). */
export function ensureActiveTab(activeId: string, tabs: FeedTab[]): string {
  return tabs.some((t) => t.id === activeId) ? activeId : PROTECTED_TAB;
}

/** Название кастомной вкладки: непустое, уместное в строке вкладок. */
export function isValidTabName(name: string): boolean {
  const trimmed = name.trim();
  return trimmed.length > 0 && trimmed.length <= 40;
}

/** Сумма приоритетов сводки для кастомной вкладки без фильтра по `kinds` (#1967). */
function sumSummaryPriorities(
  summary: NotificationSummary,
  priorities: readonly NotificationPriority[],
): number {
  if (priorities.length === 0) return summary.attention + summary.low;
  const unique = new Set(priorities);
  let total = 0;
  if (unique.has('urgent')) total += summary.urgent;
  if (unique.has('high')) total += summary.high;
  if (unique.has('medium')) total += summary.medium;
  if (unique.has('low')) total += summary.low;
  return total;
}

/** Проверяет, загружены ли все серверные страницы, способные содержать записи вкладки (#1967). */
function isUnreadScopeComplete(
  tab: FeedTab,
  customById: ReadonlyMap<string, CustomFeedTab>,
  hasMoreAttention: boolean,
  hasMoreBackground: boolean,
): boolean {
  if (tab.system === 'urgent' || tab.system === 'high') {
    return !hasMoreAttention;
  }
  if (
    tab.system === 'all' ||
    tab.system === 'tasks' ||
    tab.system === 'task_chats' ||
    tab.system === 'mentions'
  ) {
    return !hasMoreAttention && !hasMoreBackground;
  }
  const def = customById.get(tab.id);
  if (!def || def.priorities.length === 0) {
    return !hasMoreAttention && !hasMoreBackground;
  }
  const needsAttention = def.priorities.some((p) => p !== 'low');
  const needsLow = def.priorities.includes('low');
  return (!needsAttention || !hasMoreAttention) && (!needsLow || !hasMoreBackground);
}

/**
 * Вычисляет честные счётчики вкладок Центра уведомлений без прыжков при пагинации (#1967):
 * - в режиме «История» счётчики скрыты (`undefined`): это архивные фильтры без ложного итога по 1-й странице;
 * - в режиме «Новые» без поиска системные вкладки («Все», «Срочные», «Важные», «Упоминания»)
 *   и кастомные вкладки по приоритетам опираются на точную серверную сводку `summary`;
 * - для остальных случаев (поиск, кастомные вкладки по `kinds`) счётчик показывается только
 *   когда все релевантные страницы загружены, иначе `undefined` (не занижаем число).
 */
export function computeFeedTabCounts(params: {
  mode: 'unread' | 'history';
  tabs: readonly FeedTab[];
  customTabs: readonly CustomFeedTab[];
  summary?: NotificationSummary;
  unreadItems: readonly Notification[];
  searching: boolean;
  hasMoreAttention: boolean;
  hasMoreBackground: boolean;
}): Map<string, number | undefined> {
  const result = new Map<string, number | undefined>();
  if (params.mode === 'history') {
    for (const tab of params.tabs) result.set(tab.id, undefined);
    return result;
  }

  const customById = new Map(params.customTabs.map((t) => [t.id, t]));
  const { summary, searching, unreadItems, hasMoreAttention, hasMoreBackground } = params;

  for (const tab of params.tabs) {
    if (!searching && summary !== undefined) {
      if (tab.system === 'all') {
        result.set(tab.id, summary.attention + summary.low);
        continue;
      }
      if (tab.system === 'tasks' && summary.tasks !== undefined) {
        result.set(tab.id, summary.tasks);
        continue;
      }
      if (tab.system === 'task_chats' && summary.taskChats !== undefined) {
        result.set(tab.id, summary.taskChats);
        continue;
      }
      if (tab.system === 'urgent') {
        result.set(tab.id, summary.urgent);
        continue;
      }
      if (tab.system === 'high') {
        result.set(tab.id, summary.high);
        continue;
      }
      if (tab.system === 'mentions' && summary.mentions !== undefined) {
        result.set(tab.id, summary.mentions);
        continue;
      }
      if (tab.system === null) {
        const def = customById.get(tab.id);
        if (def && def.kinds.length === 0) {
          result.set(tab.id, sumSummaryPriorities(summary, def.priorities));
          continue;
        }
      }
    }

    if (isUnreadScopeComplete(tab, customById, hasMoreAttention, hasMoreBackground)) {
      result.set(tab.id, unreadItems.filter((n) => tab.match(n)).length);
    } else {
      result.set(tab.id, undefined);
    }
  }
  return result;
}
