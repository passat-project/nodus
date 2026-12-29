import { useEffect, useRef, useState } from 'react';
import { cn } from '@nodus/ui/lib/utils';

import { getCachedStickerUrl, resolveStickerMediaUrl } from './sticker-media-cache.js';

/**
 * Стикер в сетке панели (#1094, модель Telegram): медиа грузится, когда
 * ячейка подходит к видимой области (запас 200 px), анимация WebM играет
 * только у видимых — ушедшие из вида (прокрутка, скрытая вкладка) на паузе.
 * Раньше каждая ячейка сразу стартовала свой `<video autoPlay>`: десятки
 * загрузок и декодеров одновременно, видимые стикеры ждали в общей очереди.
 * Один наблюдатель на все ячейки — не по одному на стикер.
 */
const callbacks = new Map<Element, (visible: boolean) => void>();
let observer: IntersectionObserver | null = null;

function observeVisibility(el: Element, onChange: (visible: boolean) => void): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    onChange(true);
    return () => undefined;
  }
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const entry of entries) callbacks.get(entry.target)?.(entry.isIntersecting);
    },
    { rootMargin: '200px 0px' },
  );
  callbacks.set(el, onChange);
  observer.observe(el);
  return () => {
    callbacks.delete(el);
    observer?.unobserve(el);
  };
}

export function LazyStickerGlyph({
  stickerId,
  url,
  mime,
  alt,
  className,
}: {
  /** Стабильный ID стикера (#1198): позволяет читать готовый `blob:` URL из
   *  локального кэша без повторных запросов после перезагрузки/смены подписи. */
  stickerId?: string;
  url: string;
  mime: string;
  alt?: string;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [seen, setSeen] = useState(false);
  const cachedNow = stickerId ? getCachedStickerUrl(stickerId) : null;
  const [resolved, setResolved] = useState<{ id: string; url: string } | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    return observeVisibility(el, (next) => {
      setVisible(next);
      if (next) setSeen(true);
    });
  }, []);
  useEffect(() => {
    if (!seen || !stickerId || cachedNow) return;
    let cancelled = false;
    void resolveStickerMediaUrl(stickerId, url).then((nextUrl) => {
      if (!cancelled) setResolved({ id: stickerId, url: nextUrl });
    });
    return () => {
      cancelled = true;
    };
  }, [seen, stickerId, url, cachedNow]);

  const effectiveUrl = !stickerId
    ? url
    : (cachedNow ?? (resolved?.id === stickerId ? resolved.url : null));

  return (
    <span ref={ref} className={cn('inline-flex items-center justify-center', className)}>
      {!seen || !effectiveUrl ? null : mime === 'video/webm' ? (
        <PausableVideo url={effectiveUrl} playing={visible} alt={alt} />
      ) : (
        <img
          src={effectiveUrl}
          alt={alt ?? ''}
          draggable={false}
          decoding="async"
          className="size-full object-contain"
        />
      )}
    </span>
  );
}

function PausableVideo({ url, playing, alt }: { url: string; playing: boolean; alt?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    if (playing) void video.play()?.catch(() => undefined);
    else video.pause();
    return () => {
      video.pause();
    };
  }, [playing]);
  return (
    <video
      ref={ref}
      src={url}
      loop
      muted
      playsInline
      disablePictureInPicture
      aria-label={alt}
      className="size-full object-contain"
    />
  );
}
