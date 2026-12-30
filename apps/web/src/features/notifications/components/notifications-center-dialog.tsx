import { BellOff, Search, SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { isNotificationPaused, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogTitle } from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

import { PriorityCountBadge } from '../../../shared/chat/priority-count-badge.js';

import { useDebouncedValue } from '../../../shared/lib/use-debounced-value.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { SEGMENTED_ACTIVE_TONAL, SegmentedControl } from '../../../shared/ui/segmented-control.js';
import {
  flattenNotificationPages,
  useInfiniteNotifications,
  useNotificationSettings,
  useNotificationSummary,
} from '../api/notifications-api.js';
import { useNotificationDetailStore } from '../model/detail-store.js';
import { useNotificationTabsStore } from '../model/tabs-prefs-store.js';
import { NotificationSettingsPanel } from './notification-settings-panel.js';
import { NotificationSoundPopover } from './notification-sound-popover.js';
import { NotificationReader } from './notification-reader.js';
import { NotificationsFeed, type NotificationsFeedMode } from './notifications-feed.js';
import { TabEditorPanel } from './tab-editor-panel.js';

/** Режим встроенного конструктора вкладки внутри Центра уведомлений (#2072). */
type TabEditorState = { mode: 'create' } | { mode: 'edit'; tabId: string } | null;

const MODE_OPTIONS: ReadonlyArray<{ value: NotificationsFeedMode; label: string }> = [
  { value: 'unread', label: ui.notifications.modeUnread },
  { value: 'history', label: ui.notifications.modeHistory },
];

/**
 * Глобальный Центр уведомлений (#1199): среднее парящее окно по центру экрана
 * поверх любых страниц и открытых карточек сущностей (`z-[70]` через Radix
 * Dialog). Фиксированная высота (`h-[min(78vh,640px)]`) исключает прыжки
 * контейнера при переключении вкладок, поиске и входе во встроенный ридер.
 *
 * Открытие окна и просмотр списка ничего не гасят (чистая сводка со ссылками):
 * клик по уведомлению со ссылкой закрывает Центр и открывает карточку-источник;
 * для важных (`urgent`) и безисточниковых записей внутри этого же окна
 * открывается `NotificationReader` со стрелкой «К списку».
 */
export function NotificationsCenterDialog() {
  const isMobile = useIsMobile();
  const open = useNotificationDetailStore((s) => s.centerOpen);
  const notificationId = useNotificationDetailStore((s) => s.notificationId);
  const openedFromList = useNotificationDetailStore((s) => s.openedFromList);
  const backToList = useNotificationDetailStore((s) => s.backToList);
  const closeCenter = useNotificationDetailStore((s) => s.closeCenter);

  const [mode, setMode] = useState<NotificationsFeedMode>('unread');
  const [activeTabId, setActiveTabId] = useState<string>('all');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [tabEditor, setTabEditor] = useState<TabEditorState>(null);
  const [query, setQuery] = useState('');
  const debouncedQuery = useDebouncedValue(query.trim(), 200);
  const customTabs = useNotificationTabsStore((s) => s.custom);

  // Сбрасываем встроенные подэкраны при программном закрытии Центра (`closeCenter`/`reset`, #2021, #2072).
  useEffect(() => {
    if (!open) {
      setSettingsOpen(false);
      setTabEditor(null);
    }
  }, [open]);

  const feedVisible = open && !settingsOpen && tabEditor === null;
  const editingTab =
    tabEditor?.mode === 'edit'
      ? (customTabs.find((tab) => tab.id === tabEditor.tabId) ?? null)
      : null;

  const summary = useNotificationSummary();
  const settings = useNotificationSettings(open);
  const paused = isNotificationPaused(settings.data?.pauseUntil);
  const dndEnabled = settings.data?.dndEnabled ?? true;
  const attention = useInfiniteNotifications(
    'attention',
    debouncedQuery,
    feedVisible && mode === 'unread',
  );
  const low = useInfiniteNotifications('low', debouncedQuery, feedVisible && mode === 'unread');
  const history = useInfiniteNotifications(
    'all',
    debouncedQuery,
    feedVisible && mode === 'history',
  );

  const attentionItems = flattenNotificationPages(attention.data);
  const backgroundItems = flattenNotificationPages(low.data);
  const historyItems = flattenNotificationPages(history.data);

  const degraded =
    mode === 'unread'
      ? attention.isError && attention.error != null
      : history.isError && history.error != null;

  const loading =
    mode === 'unread' ? attention.isLoading && !attention.data : history.isLoading && !history.data;

  const summaryBuckets = summary.data
    ? {
        urgent: summary.data.urgent,
        important: summary.data.high,
        normal: summary.data.medium,
        quiet: summary.data.low,
      }
    : undefined;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setSettingsOpen(false);
          setTabEditor(null);
          closeCenter();
        }
      }}
    >
      <DialogContent
        mobileSheet={false}
        showCloseButton={false}
        onInteractOutside={(event) => {
          // Когда именно конструктор вкладки виден пользователю, клик мимо окна не закрывает Центр.
          if (notificationId === null && !settingsOpen && tabEditor !== null) {
            event.preventDefault();
          }
        }}
        onEscapeKeyDown={(event) => {
          // Порядок совпадает с приоритетом рендера: ридер → настройки → конструктор вкладки.
          if (notificationId !== null) {
            if (openedFromList) {
              event.preventDefault();
              backToList();
            }
            return;
          }
          if (settingsOpen) {
            event.preventDefault();
            setSettingsOpen(false);
            return;
          }
          if (tabEditor !== null) {
            event.preventDefault();
            setTabEditor(null);
          }
        }}
        className={cn(
          'flex h-[min(86vh,840px)] min-h-[420px] flex-col gap-0 overflow-hidden bg-popover p-0 text-popover-foreground sm:max-w-[min(92vw,1040px)]',
          isMobile &&
            'inset-0 top-0 left-0 h-dvh max-h-dvh min-h-0 w-screen max-w-none translate-x-0 translate-y-0 rounded-none border-0 pt-[env(safe-area-inset-top,0px)] pb-[max(var(--keyboard-inset,0px),env(safe-area-inset-bottom,0px))] sm:max-w-none',
        )}
      >
        <DialogTitle className="sr-only">{ui.notifications.centerTitle}</DialogTitle>

        {notificationId !== null ? (
          <NotificationReader inline />
        ) : settingsOpen ? (
          <NotificationSettingsPanel onBack={() => setSettingsOpen(false)} />
        ) : tabEditor !== null ? (
          <TabEditorPanel
            key={tabEditor.mode === 'edit' ? tabEditor.tabId : 'create'}
            editing={editingTab}
            onBack={() => setTabEditor(null)}
            onSaved={(savedId) => {
              setActiveTabId(savedId);
              setTabEditor(null);
            }}
            onDeleted={() => {
              setTabEditor(null);
            }}
          />
        ) : (
          <>
            {/* Шапка Центра: на десктопе в одну строку, на мобильном (< 768px) — 2 чистых ряда без переполнения (#1283). */}
            <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-2.5 md:h-14 md:flex-nowrap md:px-5 md:py-0">
              <div className="flex items-center gap-2">
                <span className="text-base font-semibold text-foreground">
                  {ui.notifications.centerTitle}
                </span>
                {summaryBuckets ? <PriorityCountBadge unread={summaryBuckets} size="sm" /> : null}
              </div>

              <div className="order-3 w-full md:order-2 md:w-auto">
                <SegmentedControl
                  value={mode}
                  options={MODE_OPTIONS}
                  onChange={setMode}
                  size="sm"
                  layout="grid"
                  activeClassName={SEGMENTED_ACTIVE_TONAL}
                  ariaLabel={ui.notifications.centerTitle}
                />
              </div>

              <div className="order-2 ml-auto flex items-center gap-1 md:order-3">
                <NotificationSoundPopover />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={ui.notifications.settingsButton}
                  title={ui.notifications.settingsButton}
                  onClick={() => setSettingsOpen(true)}
                  className={cn(
                    'text-muted-foreground hover:bg-accent hover:text-foreground max-md:size-10',
                    (paused || dndEnabled) && 'text-warning hover:text-warning',
                  )}
                >
                  {paused ? (
                    <BellOff className="size-4" strokeWidth={1.75} />
                  ) : (
                    <SlidersHorizontal className="size-4" strokeWidth={1.75} />
                  )}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={ui.common.close}
                  onClick={() => {
                    setSettingsOpen(false);
                    closeCenter();
                  }}
                  className="max-md:size-10"
                >
                  <X className="size-4" strokeWidth={1.75} />
                </Button>
              </div>
            </header>

            {/* Строка поиска по превью (серверный ?q= с debounce 200 мс):
                без нижней линии — у поля своя рамка, объединено с полосой вкладок. */}
            <div className="shrink-0 px-4 pt-3 pb-1 md:px-5">
              <div className="relative flex items-center">
                <Search
                  className="pointer-events-none absolute left-3 size-4 text-muted-foreground"
                  strokeWidth={1.75}
                />
                <Input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={ui.notifications.searchPlaceholder}
                  aria-label={ui.notifications.searchPlaceholder}
                  className="h-11 pr-11 pl-9 text-base md:h-9 md:pr-8 md:text-sm"
                />
                {query.length > 0 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={ui.notifications.searchClear}
                    onClick={() => setQuery('')}
                    className="absolute right-1 size-9 text-muted-foreground hover:text-foreground md:size-7"
                  >
                    <X className="size-3.5" strokeWidth={1.75} />
                  </Button>
                ) : null}
              </div>
            </div>

            {degraded ? (
              <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
                {ui.notifications.feedUnavailable}
              </div>
            ) : (
              <NotificationsFeed
                mode={mode}
                activeTabId={activeTabId}
                onSelectTab={setActiveTabId}
                onCreateTab={() => setTabEditor({ mode: 'create' })}
                onEditTab={(tabId) => setTabEditor({ mode: 'edit', tabId })}
                summary={summary.data}
                attentionItems={attentionItems}
                backgroundItems={backgroundItems}
                historyItems={historyItems}
                backgroundTotal={
                  debouncedQuery.length > 0 ? backgroundItems.length : (summary.data?.low ?? 0)
                }
                loading={loading}
                searching={debouncedQuery.length > 0}
                hasMoreAttention={Boolean(attention.hasNextPage)}
                loadingMoreAttention={attention.isFetchingNextPage}
                onLoadMoreAttention={() => void attention.fetchNextPage()}
                hasMoreBackground={Boolean(low.hasNextPage)}
                loadingMoreBackground={low.isFetchingNextPage}
                onLoadMoreBackground={() => void low.fetchNextPage()}
                hasMoreHistory={Boolean(history.hasNextPage)}
                loadingMoreHistory={history.isFetchingNextPage}
                onLoadMoreHistory={() => void history.fetchNextPage()}
              />
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
