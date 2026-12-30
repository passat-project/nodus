import { ArrowLeft, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  ALL_NOTIFICATION_CATEGORIES,
  notificationPrioritySchema,
  ui,
  type NotificationCategory,
  type NotificationKind,
  type NotificationPriority,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { Input } from '@nodus/ui/components/input';
import { Label } from '@nodus/ui/components/label';
import { cn } from '@nodus/ui/lib/utils';

import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { isValidTabName, type CustomFeedTab } from '../model/feed-tabs.js';
import { KINDS_BY_CATEGORY } from '../model/tab-event-groups.js';
import { useNotificationTabsStore } from '../model/tabs-prefs-store.js';
import { TabEditorEventsPane } from './tab-editor-events-pane.js';

/** Список приоритетов из контракта в каноническом порядке. */
const PRIORITY_OPTIONS = notificationPrioritySchema.options;

/** Русские подписи приоритетов для конструктора вкладки. */
const PRIORITY_LABEL: Record<NotificationPriority, string> = {
  urgent: ui.notifications.priorityUrgent,
  high: ui.notifications.priorityHigh,
  medium: ui.notifications.priorityMedium,
  low: ui.notifications.priorityLow,
};

/** Подбирает стартовую активную категорию: первая категория с выбранными событиями или `tasks`. */
function resolveInitialCategory(initialKinds: readonly NotificationKind[]): NotificationCategory {
  if (initialKinds.length > 0) {
    const selected = new Set(initialKinds);
    const matched = ALL_NOTIFICATION_CATEGORIES.find((category) =>
      KINDS_BY_CATEGORY[category].some((kind) => selected.has(kind)),
    );
    if (matched) return matched;
  }
  return 'tasks';
}

/** Формирует лаконичную живую сводку выбранных фильтров для футера конструктора. */
function formatFilterSummary(
  priorities: readonly NotificationPriority[],
  kinds: readonly NotificationKind[],
): string {
  const parts: string[] = [];
  if (priorities.length > 0) {
    const labels = priorities.map((p) => PRIORITY_LABEL[p]).join(', ');
    parts.push(`${ui.notifications.tabsSummaryPriorities}: ${labels}`);
  }
  if (kinds.length > 0) {
    parts.push(`${ui.notifications.tabsSummaryEvents}: ${kinds.length}`);
  }
  return parts.length > 0 ? parts.join(' · ') : ui.notifications.tabAnyFilter;
}

/**
 * Встроенный 2-колоночный конструктор вкладки внутри окна Центра уведомлений (#2072):
 * - живёт на всей площади окна Центра (без вложенной модалки и бага wheel-скролла);
 * - отвечает ТОЛЬКО за создание/редактирование одной вкладки (управление системными
 *   вкладками и порядком вынесено в `TabsManagePopover`);
 * - сверху компактно в один ряд: «Название» + «Приоритеты»;
 * - ниже единый 2-колоночный выбор «категории слева → события/подгруппы и поиск справа».
 */
export function TabEditorPanel({
  editing,
  onBack,
  onSaved,
  onDeleted,
}: {
  /** `null` — создание новой вкладки; иначе редактирование существующей. */
  editing: CustomFeedTab | null;
  onBack: () => void;
  onSaved: (tabId: string) => void;
  onDeleted?: () => void;
}) {
  const isMobile = useIsMobile();
  const addTab = useNotificationTabsStore((s) => s.addTab);
  const updateTab = useNotificationTabsStore((s) => s.updateTab);
  const removeTab = useNotificationTabsStore((s) => s.removeTab);

  const [name, setName] = useState(editing?.name ?? '');
  const [kinds, setKinds] = useState<NotificationKind[]>(editing?.kinds ?? []);
  const [priorities, setPriorities] = useState<NotificationPriority[]>(editing?.priorities ?? []);
  const [activeCategory, setActiveCategory] = useState<NotificationCategory>(() =>
    resolveInitialCategory(editing?.kinds ?? []),
  );
  const [searchQuery, setSearchQuery] = useState('');

  const selectedSet = useMemo(() => new Set(kinds), [kinds]);
  const nameValid = isValidTabName(name);
  const changed =
    editing === null ||
    name.trim() !== editing.name ||
    JSON.stringify([...kinds].sort()) !== JSON.stringify([...editing.kinds].sort()) ||
    JSON.stringify([...priorities].sort()) !== JSON.stringify([...editing.priorities].sort());
  const canSubmit = nameValid && changed;
  const hasFilters = kinds.length > 0 || priorities.length > 0;
  const summaryText = useMemo(() => formatFilterSummary(priorities, kinds), [priorities, kinds]);

  /** Переключает один элемент списка (приоритет или тип события). */
  function toggleItem<T extends string>(list: T[], value: T, set: (next: T[]) => void): void {
    set(list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);
  }

  /** Включает или снимает пачку типов событий (целую категорию или подгруппу). */
  function toggleKindsBatch(batch: readonly NotificationKind[]): void {
    const allSelected = batch.every((kind) => selectedSet.has(kind));
    if (allSelected) {
      const drop = new Set<NotificationKind>(batch);
      setKinds((prev) => prev.filter((kind) => !drop.has(kind)));
    } else {
      setKinds((prev) => [...new Set([...prev, ...batch])]);
    }
  }

  /** Сохраняет новую или изменённую вкладку и возвращает её ID. */
  function submit(): void {
    if (!canSubmit) return;
    if (editing === null) {
      const createdId = addTab(name, kinds, priorities);
      onSaved(createdId);
    } else {
      updateTab(editing.id, { name, kinds, priorities });
      onSaved(editing.id);
    }
  }

  /** Удаляет редактируемую пользовательскую вкладку. */
  function handleDelete(): void {
    if (editing === null) return;
    removeTab(editing.id);
    (onDeleted ?? onBack)();
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Шапка экрана (h-14 — на одной горизонтали с шапками Центра и Настроек) */}
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-4 md:px-5">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onBack}
          className="gap-1.5 text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" strokeWidth={1.75} />
          <span>{ui.notifications.backToList}</span>
        </Button>
        <span className="text-base font-semibold text-foreground">
          {editing === null ? ui.notifications.tabsDialogCreate : ui.notifications.tabsDialogEdit}
        </span>
        {editing !== null ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleDelete}
            className="ml-auto gap-1.5 text-muted-foreground hover:text-destructive"
          >
            <Trash2 className="size-4" strokeWidth={1.75} />
            <span>{ui.notifications.tabsDelete}</span>
          </Button>
        ) : null}
      </header>

      {/* Основная область конструктора: верхний ряд + 2-колоночный выбор событий */}
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden px-4 py-4 md:px-6">
        <div className="grid shrink-0 grid-cols-1 gap-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="notification-tab-name">{ui.notifications.tabsNameLabel}</Label>
            <Input
              id="notification-tab-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && canSubmit) submit();
              }}
              placeholder={ui.notifications.tabsNamePlaceholder}
              maxLength={40}
              autoFocus={!isMobile}
              className="h-8 shrink-0"
            />
          </div>

          <fieldset className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-sm font-medium text-foreground">
                {ui.notifications.tabsPrioritiesLabel}
              </span>
              <span className="text-xs text-muted-foreground">
                {ui.notifications.tabsPrioritiesHint}
              </span>
            </div>
            <div className="flex h-8 flex-wrap items-center gap-x-4 gap-y-1.5">
              {PRIORITY_OPTIONS.map((priority) => (
                <label
                  key={priority}
                  className="flex cursor-pointer items-center gap-1.5 text-sm text-foreground"
                >
                  <Checkbox
                    checked={priorities.includes(priority)}
                    onCheckedChange={() => toggleItem(priorities, priority, setPriorities)}
                  />
                  <span>{PRIORITY_LABEL[priority]}</span>
                </label>
              ))}
            </div>
          </fieldset>
        </div>

        {/* Единый 2-колоночный выбор: 7 категорий слева · события/подгруппы и поиск справа */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border/70 bg-card md:flex-row">
          <aside
            aria-label={ui.notifications.categoriesTitle}
            className="flex max-h-44 shrink-0 flex-col gap-0.5 overflow-x-hidden overflow-y-auto border-b border-border/70 bg-muted/20 p-2 md:max-h-none md:w-72 md:border-r md:border-b-0"
          >
            {ALL_NOTIFICATION_CATEGORIES.map((category) => {
              const categoryKinds = KINDS_BY_CATEGORY[category];
              const selectedCount = categoryKinds.filter((kind) => selectedSet.has(kind)).length;
              const checked: boolean | 'indeterminate' =
                selectedCount === 0
                  ? false
                  : selectedCount === categoryKinds.length
                    ? true
                    : 'indeterminate';
              const isActive = category === activeCategory && searchQuery.trim().length === 0;
              const counterLabel =
                selectedCount === 0
                  ? null
                  : selectedCount === categoryKinds.length
                    ? categoryKinds.length > 1
                      ? ui.notifications.tabsEventsAllSelected
                      : null
                    : `${selectedCount}/${categoryKinds.length}`;

              return (
                <div
                  key={category}
                  className={cn(
                    'flex min-h-8 items-center rounded-lg pl-2 text-sm transition-colors',
                    isActive
                      ? 'bg-accent font-medium text-foreground'
                      : 'text-foreground/85 hover:bg-accent/50',
                  )}
                >
                  <Checkbox
                    checked={checked}
                    aria-label={ui.notifications.categoryLabels[category]}
                    className="after:-inset-1.5"
                    onCheckedChange={() => {
                      toggleKindsBatch(categoryKinds);
                      setActiveCategory(category);
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setActiveCategory(category);
                      if (searchQuery.length > 0) setSearchQuery('');
                    }}
                    className="relative flex min-w-0 flex-1 items-center justify-between gap-2 self-stretch py-1.5 pr-2 pl-2 text-left"
                  >
                    <span className="leading-snug">
                      {ui.notifications.categoryLabels[category]}
                    </span>
                    {counterLabel ? (
                      <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                        {counterLabel}
                      </span>
                    ) : null}
                  </button>
                </div>
              );
            })}
          </aside>

          <TabEditorEventsPane
            activeCategory={activeCategory}
            selectedKinds={kinds}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            onToggleKind={(kind) => toggleItem(kinds, kind, setKinds)}
            onToggleKindsBatch={toggleKindsBatch}
          />
        </div>
      </div>

      {/* Футер конструктора: живая сводка слева, Отмена (ghost) + Создать/Сохранить справа */}
      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 md:px-6">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">{summaryText}</span>
          {hasFilters ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setKinds([]);
                setPriorities([]);
              }}
              className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
            >
              {ui.notifications.tabsResetFilters}
            </Button>
          ) : null}
        </div>

        <div className="ml-auto flex items-center gap-2">
          <Button type="button" variant="ghost" onClick={onBack}>
            {ui.notifications.tabsCancelButton}
          </Button>
          <Button type="button" disabled={!canSubmit} onClick={submit}>
            {editing === null ? ui.notifications.tabsCreateButton : ui.notifications.tabsSaveButton}
          </Button>
        </div>
      </footer>
    </div>
  );
}
