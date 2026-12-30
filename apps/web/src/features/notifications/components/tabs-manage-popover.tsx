import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical, Lock, Pencil, Plus, RotateCcw, Settings2, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { Switch } from '@nodus/ui/components/switch';
import { cn } from '@nodus/ui/lib/utils';

import {
  MOVABLE_SYSTEM_TAB_IDS,
  resolveOrderedTabEntries,
  type CustomFeedTab,
  type ManagedTabEntry,
} from '../model/feed-tabs.js';
import { useNotificationTabsStore } from '../model/tabs-prefs-store.js';

/** Проверяет, совпадает ли текущий состав и полный порядок вкладок (включая свои) с дефолтным. */
function isDefaultLayout(
  entries: readonly ManagedTabEntry[],
  hiddenSystemCount: number,
  custom: readonly CustomFeedTab[],
): boolean {
  if (hiddenSystemCount > 0) return false;
  const defaultIds = [...MOVABLE_SYSTEM_TAB_IDS, ...custom.map((tab) => tab.id)];
  if (entries.length !== defaultIds.length) return false;
  return defaultIds.every((id, index) => entries[index]?.id === id);
}

/** Сортируемая строка вкладки внутри поповера управления (#2072). */
function SortableManagedTabRow({
  entry,
  onToggleSystem,
  onEditCustom,
  onDeleteCustom,
}: {
  entry: ManagedTabEntry;
  onToggleSystem: (visible: boolean) => void;
  onEditCustom: () => void;
  onDeleteCustom: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: entry.id,
  });

  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
      }}
      className={cn(
        'flex min-h-8 items-center gap-2 rounded-lg px-2 py-1.5 text-sm transition-colors',
        isDragging ? 'z-10 bg-accent shadow-sm' : 'hover:bg-accent/50',
      )}
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        aria-label={`${entry.label}: ${ui.notifications.tabsManageDragHandle}`}
        title={ui.notifications.tabsManageDragHandle}
        className="flex size-6 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground hover:text-foreground active:cursor-grabbing"
      >
        <GripVertical className="size-4" strokeWidth={1.75} aria-hidden />
      </button>

      <span
        className={cn(
          'min-w-0 flex-1 leading-snug break-words',
          entry.visible ? 'text-foreground' : 'text-muted-foreground',
        )}
      >
        {entry.label}
      </span>

      {entry.system !== null ? (
        <Switch checked={entry.visible} onCheckedChange={onToggleSystem} aria-label={entry.label} />
      ) : (
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`${ui.notifications.tabsEdit}: ${entry.label}`}
            title={ui.notifications.tabsEdit}
            onClick={onEditCustom}
            className="text-muted-foreground hover:text-foreground"
          >
            <Pencil className="size-[0.8rem]" strokeWidth={1.75} />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`${ui.notifications.tabsDelete}: ${entry.label}`}
            title={ui.notifications.tabsDelete}
            onClick={onDeleteCustom}
            className="text-muted-foreground hover:text-destructive"
          >
            <Trash2 className="size-[0.8rem]" strokeWidth={1.75} />
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * Выпадающая панель управления вкладками Центра уведомлений (#2072):
 * живёт справа на полосе вкладок (по аналогии с шестерёнкой колонок таблиц).
 * Позволяет мгновенно включать/выключать системные вкладки, менять порядок
 * всех вкладок перетаскиванием (кроме закреплённой «Все»), редактировать и
 * удалять пользовательские вкладки и переходить к созданию новой вкладки.
 */
export function TabsManagePopover({
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  onCreateTab,
  onEditTab,
}: {
  /** Управляемое открытие поповера (например, из ПКМ-меню системной вкладки). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onCreateTab: () => void;
  onEditTab: (tabId: string) => void;
}) {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = controlledOnOpenChange ?? setInternalOpen;
  const custom = useNotificationTabsStore((s) => s.custom);
  const hiddenSystem = useNotificationTabsStore((s) => s.hiddenSystem);
  const order = useNotificationTabsStore((s) => s.order);
  const hideSystemTab = useNotificationTabsStore((s) => s.hideSystemTab);
  const showSystemTab = useNotificationTabsStore((s) => s.showSystemTab);
  const removeTab = useNotificationTabsStore((s) => s.removeTab);
  const setOrder = useNotificationTabsStore((s) => s.setOrder);
  const resetTabLayout = useNotificationTabsStore((s) => s.resetTabLayout);

  const entries = useMemo(
    () => resolveOrderedTabEntries(custom, hiddenSystem, order),
    [custom, hiddenSystem, order],
  );
  const entryIds = useMemo(() => entries.map((e) => e.id), [entries]);
  const showReset = !isDefaultLayout(entries, hiddenSystem.length, custom);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  /** Фиксирует новый порядок вкладок после завершения перетаскивания. */
  function handleDragEnd({ active, over }: DragEndEvent): void {
    if (!over || active.id === over.id) return;
    const from = entryIds.indexOf(String(active.id));
    const to = entryIds.indexOf(String(over.id));
    if (from < 0 || to < 0 || from === to) return;
    setOrder(arrayMove(entryIds, from, to));
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="shrink-0 text-muted-foreground hover:text-foreground"
          aria-label={ui.notifications.tabsManage}
          title={ui.notifications.tabsManage}
        >
          <Settings2 className="size-4" strokeWidth={1.75} />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[22rem] max-w-[calc(100vw-2rem)] p-0">
        <div className="flex items-start justify-between gap-2 border-b border-border/60 px-3 py-2.5">
          <div className="min-w-0">
            <div className="text-sm font-semibold text-foreground">
              {ui.notifications.tabsManageTitle}
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {ui.notifications.tabsManageHint}
            </p>
          </div>
          {showReset ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={resetTabLayout}
              className="h-6 shrink-0 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
            >
              <RotateCcw className="size-[0.6rem]" strokeWidth={1.75} />
              <span>{ui.notifications.tabsManageReset}</span>
            </Button>
          ) : null}
        </div>

        <div className="max-h-80 overflow-x-hidden overflow-y-auto px-1.5 py-1.5">
          {/* Закреплённая системная вкладка «Все»: всегда первая и не скрывается. */}
          <div className="flex min-h-8 items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-muted-foreground">
            <span className="flex size-6 shrink-0 items-center justify-center" aria-hidden>
              <Lock className="size-[0.8rem]" strokeWidth={1.75} />
            </span>
            <span className="min-w-0 flex-1 font-medium text-foreground">
              {ui.notifications.pillAll}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {ui.notifications.tabsManageAllPinned}
            </span>
          </div>

          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleDragEnd}
          >
            <SortableContext items={entryIds} strategy={verticalListSortingStrategy}>
              <div className="flex flex-col gap-0.5">
                {entries.map((entry) => (
                  <SortableManagedTabRow
                    key={entry.id}
                    entry={entry}
                    onToggleSystem={(checked) => {
                      if (entry.system === null) return;
                      if (checked) showSystemTab(entry.system);
                      else hideSystemTab(entry.system);
                    }}
                    onEditCustom={() => {
                      setOpen(false);
                      onEditTab(entry.id);
                    }}
                    onDeleteCustom={() => removeTab(entry.id)}
                  />
                ))}
              </div>
            </SortableContext>
          </DndContext>
        </div>

        <div className="border-t border-border/60 p-1.5">
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setOpen(false);
              onCreateTab();
            }}
            className="w-full justify-start gap-2 text-foreground"
          >
            <Plus className="size-4" strokeWidth={1.75} />
            <span>{ui.notifications.tabCreate}</span>
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
