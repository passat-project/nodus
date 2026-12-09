import { useEffect, useMemo, useRef } from 'react';
import { SHELL_PANEL_HEIGHT, ui, type DownloadEntry } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import type { DesktopDownloadOpenResult } from '../../shared/desktop/desktop-bridge.js';
import { downloadDayGroup } from './downloads-format.js';
import { ActiveDownloadRow, CompletedDownloadRow } from './downloads-row.js';
import { useDownloadsStore, type ActiveDownload } from './downloads-store.js';

/**
 * Единая панель «Загрузки» (Вариант 3, #1358):
 * - режим `'toast'` — компактный автопоказ при старте/завершении скачивания
 *   (шапка «СКАЧИВАНИЕ ФАЙЛА / ФАЙЛ СКАЧАН» + ссылка «Все загрузки», автоскрытие
 *   через 2 с после завершения с паузой на hover);
 * - режим `'list'` — полный список истории с группами «Сегодня / Вчера / дата»,
 *   видимой полосой прокрутки и кнопкой «Очистить».
 *
 * Внутри `AppShell` (`fallback=false`) позиционируется в родителе `[data-soft-frame]`
 * как `absolute top-2 right-0 rounded-2xl` — пиксел в пиксел по верхнему и правому
 * краю плавающей рамы и с тем же скруглением угла.
 */
export function DownloadsPanel({ fallback }: { fallback: boolean }) {
  const panelMode = useDownloadsStore((s) => s.panelMode);
  const entries = useDownloadsStore((s) => s.entries);
  const ready = useDownloadsStore((s) => s.ready);
  const active = useDownloadsStore((s) => s.active);
  const toastIds = useDownloadsStore((s) => s.toastIds);
  const openList = useDownloadsStore((s) => s.openList);
  const close = useDownloadsStore((s) => s.close);
  const setHovered = useDownloadsStore((s) => s.setHovered);
  const clearHistory = useDownloadsStore((s) => s.clearHistory);
  const reveal = useDownloadsStore((s) => s.reveal);
  const openFile = useDownloadsStore((s) => s.openFile);

  const panelRef = useRef<HTMLElement>(null);
  const isOpen = panelMode !== 'closed';

  // Закрытие по Escape (в capture-фазе со stopPropagation, чтобы не закрывать
  // одновременно открытую под панелью карточку SliderPanel) и клику мимо.
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      if (target.closest('[data-downloads-trigger]')) return;
      close();
    };
    window.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [isOpen, close]);

  // Записи для компактного режима `'toast'`: активные + свежие завершённые из серии.
  const toastEntries = useMemo(() => {
    if (panelMode !== 'toast') return [];
    const activeIds = new Set(active.map((item) => item.id));
    const entryById = new Map(entries.map((entry) => [entry.id, entry]));
    const recent: DownloadEntry[] = [];
    for (const id of toastIds) {
      if (activeIds.has(id)) continue;
      const entry = entryById.get(id);
      if (entry) recent.push(entry);
    }
    return recent;
  }, [panelMode, active, entries, toastIds]);

  // Дневные группы для полного списка `'list'`.
  const dayGroups = useMemo(() => {
    if (panelMode !== 'list') return [];
    const now = new Date();
    const groups: Array<{ key: string; label: string; items: DownloadEntry[] }> = [];
    const byKey = new Map<string, { key: string; label: string; items: DownloadEntry[] }>();
    for (const entry of entries) {
      const { key, label } = downloadDayGroup(entry.finishedAtMs, now);
      let group = byKey.get(key);
      if (!group) {
        group = { key, label, items: [] };
        byKey.set(key, group);
        groups.push(group);
      }
      group.items.push(entry);
    }
    return groups;
  }, [panelMode, entries]);

  if (!isOpen) return null;

  const isToast = panelMode === 'toast';
  const toastTitle =
    active.length > 0 ? ui.desktop.downloadsDownloadingTitle : ui.desktop.downloadTitle;

  return (
    <section
      ref={panelRef}
      role="dialog"
      aria-label={ui.desktop.downloadsTitle}
      data-downloads-panel
      data-downloads-mode={panelMode}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={fallback ? { top: SHELL_PANEL_HEIGHT + 8 } : undefined}
      className={cn(
        'z-[70] w-[380px] max-w-[calc(100%-1rem)] rounded-2xl border border-border bg-popover p-3 text-popover-foreground shadow-lg dark:shadow-none',
        fallback ? 'fixed right-2' : 'absolute top-2 right-0',
      )}
    >
      {isToast ? (
        <ToastBody
          title={toastTitle}
          active={active}
          entries={toastEntries}
          onOpenList={openList}
          onReveal={reveal}
          onOpenFile={openFile}
        />
      ) : (
        <ListBody
          active={active}
          groups={dayGroups}
          hasEntries={entries.length > 0}
          ready={ready}
          onClear={() => void clearHistory()}
          onReveal={reveal}
          onOpenFile={openFile}
        />
      )}
    </section>
  );
}

/** Содержимое компактного автоуведомления (режим `'toast'`). */
function ToastBody({
  title,
  active,
  entries,
  onOpenList,
  onReveal,
  onOpenFile,
}: {
  title: string;
  active: ActiveDownload[];
  entries: DownloadEntry[];
  onOpenList: () => void;
  onReveal: (path: string) => Promise<boolean>;
  onOpenFile: (path: string) => Promise<DesktopDownloadOpenResult>;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between px-2">
        <span className="text-[11px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
          {title}
        </span>
        <button
          type="button"
          onClick={onOpenList}
          className="cursor-pointer text-[11px] text-muted-foreground transition-colors hover:text-foreground"
        >
          {ui.desktop.downloadsAll}
        </button>
      </div>
      <div className="flex flex-col gap-0.5">
        {active.map((item) => (
          <ActiveDownloadRow key={item.id} item={item} />
        ))}
        {entries.map((entry) => (
          <CompletedDownloadRow
            key={entry.id}
            entry={entry}
            justNow
            onReveal={onReveal}
            onOpen={onOpenFile}
          />
        ))}
      </div>
    </div>
  );
}

/** Содержимое полного списка загрузок с группами по дням и видимым скроллом (режим `'list'`). */
function ListBody({
  active,
  groups,
  hasEntries,
  ready,
  onClear,
  onReveal,
  onOpenFile,
}: {
  active: ActiveDownload[];
  groups: Array<{ key: string; label: string; items: DownloadEntry[] }>;
  hasEntries: boolean;
  ready: boolean;
  onClear: () => void;
  onReveal: (path: string) => Promise<boolean>;
  onOpenFile: (path: string) => Promise<DesktopDownloadOpenResult>;
}) {
  return (
    <div className="flex flex-col">
      <div className="flex items-center justify-between border-b border-border px-2 pb-2">
        <span className="text-[11px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
          {ui.desktop.downloadsTitle}
        </span>
        {hasEntries ? (
          <button
            type="button"
            onClick={onClear}
            className="cursor-pointer text-[11px] text-muted-foreground transition-colors hover:text-foreground"
          >
            {ui.desktop.downloadsClear}
          </button>
        ) : null}
      </div>
      {active.length > 0 || hasEntries ? (
        <div
          className="flex max-h-[380px] flex-col gap-1 overflow-y-auto pt-1.5"
          data-downloads-scroll
        >
          {active.length > 0 ? (
            <div className="flex flex-col gap-0.5">
              {active.map((item) => (
                <ActiveDownloadRow key={item.id} item={item} />
              ))}
            </div>
          ) : null}
          {groups.map((group) => (
            <div key={group.key} className="flex flex-col gap-0.5">
              <div className="px-2 pt-1.5 pb-0.5 text-[10px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
                {group.label}
              </div>
              {group.items.map((entry) => (
                <CompletedDownloadRow
                  key={entry.id}
                  entry={entry}
                  onReveal={onReveal}
                  onOpen={onOpenFile}
                />
              ))}
            </div>
          ))}
        </div>
      ) : ready ? (
        <div className="py-5 text-center text-sm text-muted-foreground">
          {ui.desktop.downloadsEmpty}
        </div>
      ) : null}
    </div>
  );
}
