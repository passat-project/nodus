import type { CSSProperties } from 'react';

/**
 * Рендер одного стикера (#143): WebM (Telegram-формат) — беззвучное
 * зацикленное видео; WebP/PNG — img (анимированный WebP играет сам,
 * прозрачность работает во всех браузерах — Safari не умеет alpha у WebM).
 * Отдельный модуль (#288): глиф нужен и цитате ответа (message-headers) —
 * импорт из sticker-message давал бы цикл (там импортируется ReplyHeader).
 */
export function StickerGlyph({
  url,
  mime,
  alt,
  className,
  style,
}: {
  url: string;
  mime: string;
  alt?: string;
  className?: string;
  /** Резерв габаритов бокса до загрузки медиа (#1611), чтобы лента не прыгала. */
  style?: CSSProperties;
}) {
  if (mime === 'video/webm') {
    return (
      <video
        src={url}
        autoPlay
        loop
        muted
        playsInline
        disablePictureInPicture
        className={className}
        style={style}
        aria-label={alt}
      />
    );
  }
  return <img src={url} alt={alt ?? ''} draggable={false} className={className} style={style} />;
}
