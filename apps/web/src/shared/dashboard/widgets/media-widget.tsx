import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, ImageOff, Maximize2, RefreshCw } from 'lucide-react';
import { useNavigate } from '@tanstack/react-router';
import { ui, type DashboardWidget, type MediaWidgetItem } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { useDashboardRuntime } from '../model/dashboard-runtime.js';
import { MediaLightbox, type LightboxSlide } from './media-lightbox.js';
import { isInternalPortalPath, isSafeExternalHttpUrl } from './widget-icons.js';

type MediaConfig = Extract<DashboardWidget, { kind: 'media' }>;

/** Формирует строку даты `YYYY-MM-DD` в локальном поясе для ежедневного cache-busting адвент-календаря. */
export function buildDailyDateStamp(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Вычисляет итоговый `src` картинки медиа-виджета (Р9 #1466):
 * - для внешней ссылки с `cacheBustDaily: true` добавляет query-параметр `_d=YYYY-MM-DD`;
 * - для загруженного файла портала строит `/api/v1/files/:fileId/content` (или preview из runtime).
 */
export function resolveMediaItemSrc(
  item: MediaWidgetItem,
  retryNonce: number,
  resolveFileUrl?: (fileId: string) => string,
  now = new Date(),
): string {
  if (item.source === 'file') {
    const base = resolveFileUrl
      ? resolveFileUrl(item.fileId)
      : `/api/v1/files/${item.fileId}/content`;
    return retryNonce > 0 ? `${base}${base.includes('?') ? '&' : '?'}_r=${retryNonce}` : base;
  }
  const url = item.url;
  if (url.startsWith('data:') || (!item.cacheBustDaily && retryNonce === 0)) return url;
  try {
    const isRelative = url.startsWith('/');
    const parsed = new URL(url, isRelative ? 'https://portal.invalid' : undefined);
    if (item.cacheBustDaily) parsed.searchParams.set('_d', buildDailyDateStamp(now));
    if (retryNonce > 0) parsed.searchParams.set('_r', String(retryNonce));
    return isRelative ? `${parsed.pathname}${parsed.search}${parsed.hash}` : parsed.toString();
  } catch {
    return url;
  }
}

/**
 * Медиа-виджет «Изображение / Галерея» (Р9 #1466):
 * - одиночная картинка (в т.ч. адвент-календарь по внешней ссылке без SSRF с ежедневным `_d`);
 * - карусель слайдшоу с автопролистыванием;
 * - сетка миниатюр корпоративных фото с открытием на весь экран в лайтбоксе;
 * - заглушка с кнопкой «Повторить» при недоступной внешней ссылке (C4).
 */
export function MediaWidget({ widget, isEditing }: { widget: MediaConfig; isEditing: boolean }) {
  const navigate = useNavigate();
  const runtime = useDashboardRuntime();
  const [activeIdx, setActiveIdx] = useState(0);
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const [failedMap, setFailedMap] = useState<Record<string, boolean>>({});
  const [retryMap, setRetryMap] = useState<Record<string, number>>({});

  const items = widget.items;
  const safeIdx = items.length > 0 ? activeIdx % items.length : 0;

  useEffect(() => {
    if (isEditing || widget.displayMode !== 'carousel' || items.length < 2) return;
    if (widget.autoPlaySeconds <= 0) return;
    const timer = window.setInterval(() => {
      setActiveIdx((prev) => (prev + 1) % items.length);
    }, widget.autoPlaySeconds * 1000);
    return () => window.clearInterval(timer);
  }, [isEditing, items.length, widget.autoPlaySeconds, widget.displayMode]);

  const slides: LightboxSlide[] = useMemo(
    () =>
      items.map((item) => ({
        id: item.id,
        src: resolveMediaItemSrc(item, retryMap[item.id] ?? 0, runtime.resolveFileUrl),
        caption: item.caption,
      })),
    [items, retryMap, runtime.resolveFileUrl],
  );

  if (items.length === 0) {
    return (
      <div className="flex h-full items-center justify-center rounded-lg border border-dashed border-border bg-muted/30 p-4 text-center text-body-xs text-muted-foreground">
        {ui.reports.media.emptyMedia}
      </div>
    );
  }

  const handleActivate = (item: MediaWidgetItem, idx: number) => {
    if (isEditing) return;
    if (item.linkTo) {
      if (isInternalPortalPath(item.linkTo)) {
        void navigate({ href: item.linkTo });
        return;
      }
      if (isSafeExternalHttpUrl(item.linkTo)) {
        window.open(item.linkTo, '_blank', 'noopener,noreferrer');
        return;
      }
    }
    setLightboxIdx(idx);
  };

  const renderTile = (item: MediaWidgetItem, idx: number, compactCaption = false) => {
    const src = slides[idx]?.src ?? '';
    // Ключуем ошибку по `${item.id}:${src}`, чтобы правка URL или обновление подписи сразу снимали заглушку.
    const errorKey = `${item.id}:${src}`;
    const failed = failedMap[errorKey] === true;

    if (failed) {
      return (
        <div
          key={item.id}
          className="flex h-full w-full flex-col items-center justify-center gap-2 rounded-lg border border-border bg-muted/40 p-3 text-center text-xs text-muted-foreground"
        >
          <ImageOff className="size-5 text-muted-foreground/70" />
          <span>{ui.reports.media.imageError}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              setFailedMap((prev) => ({ ...prev, [errorKey]: false }));
              setRetryMap((prev) => ({ ...prev, [item.id]: (prev[item.id] ?? 0) + 1 }));
            }}
          >
            <RefreshCw className="mr-1.5 size-4" />
            {ui.home.dashboard.retry}
          </Button>
        </div>
      );
    }

    return (
      <div
        key={item.id}
        role={!isEditing ? 'button' : undefined}
        tabIndex={!isEditing ? 0 : undefined}
        onClick={() => handleActivate(item, idx)}
        onKeyDown={(e) => {
          if (!isEditing && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            handleActivate(item, idx);
          }
        }}
        className={cn(
          'group/media relative h-full w-full overflow-hidden rounded-lg',
          widget.fit === 'cover' ? 'bg-muted/20' : 'bg-transparent',
          !isEditing &&
            'cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        )}
      >
        <img
          src={src}
          alt={item.caption ?? widget.title}
          referrerPolicy="no-referrer"
          loading="lazy"
          onError={() => setFailedMap((prev) => ({ ...prev, [errorKey]: true }))}
          className={cn(
            'h-full w-full transition-transform duration-300',
            widget.fit === 'contain' ? 'object-contain' : 'object-cover',
            !isEditing && widget.fit === 'cover' && 'group-hover/media:scale-[1.02]',
          )}
        />
        {!isEditing && !item.linkTo ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-2 right-2 flex size-7 items-center justify-center rounded-md bg-card/85 text-foreground opacity-0 backdrop-blur-xs transition-opacity group-hover/media:opacity-100"
          >
            <Maximize2 className="size-4" />
          </span>
        ) : null}
        {item.caption ? (
          <div
            className={cn(
              'pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/65 via-black/35 to-transparent px-2.5 text-white',
              compactCaption ? 'py-1 text-[11px]' : 'py-2 text-xs',
            )}
          >
            <span className="line-clamp-1 font-medium">{item.caption}</span>
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <>
      {widget.displayMode === 'grid' ? (
        <div
          className={cn(
            'grid h-full auto-rows-fr gap-2.5 overflow-y-auto pr-0.5',
            items.length === 1
              ? 'grid-cols-1'
              : items.length === 2
                ? 'grid-cols-2'
                : 'grid-cols-2 md:grid-cols-3',
          )}
        >
          {items.map((item, idx) => (
            <div key={item.id} className="min-h-[140px]">
              {renderTile(item, idx, true)}
            </div>
          ))}
        </div>
      ) : widget.displayMode === 'carousel' && items.length > 1 ? (
        <div className="relative h-full w-full">
          {renderTile(items[safeIdx]!, safeIdx)}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={ui.reports.media.lightboxPrev}
            onClick={(e) => {
              e.stopPropagation();
              setActiveIdx((prev) => (prev - 1 + items.length) % items.length);
            }}
            className="absolute top-1/2 left-2 -translate-y-1/2 bg-card/85 backdrop-blur-xs hover:bg-card"
          >
            <ChevronLeft className="size-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={ui.reports.media.lightboxNext}
            onClick={(e) => {
              e.stopPropagation();
              setActiveIdx((prev) => (prev + 1) % items.length);
            }}
            className="absolute top-1/2 right-2 -translate-y-1/2 bg-card/85 backdrop-blur-xs hover:bg-card"
          >
            <ChevronRight className="size-4" />
          </Button>
          <div className="absolute right-2 bottom-2 rounded-md bg-card/85 px-1.5 py-0.5 font-mono text-[11px] text-foreground tabular-nums backdrop-blur-xs">
            {safeIdx + 1} / {items.length}
          </div>
        </div>
      ) : (
        renderTile(items[0]!, 0)
      )}

      <MediaLightbox slides={slides} index={lightboxIdx} onIndexChange={setLightboxIdx} />
    </>
  );
}
