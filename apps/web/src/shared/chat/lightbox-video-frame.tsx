import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { MessageAttachment } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useVideoPlayer } from '../files/use-video-player.js';
import { VideoControlBar } from '../files/video-control-bar.js';
import { seekVideoByJLKey } from '../files/video-seek-keys.js';

/** Шаг громкости ↑/↓ — как у нативных медиа-контролов и «Кинозала» (5%). */
const VOLUME_STEP = 0.05;

/** Проверка, что фокус на кнопке/ссылке (пробел должен нажимать элемент, а не плеер). */
function spaceBelongsToPlayer(target: EventTarget | null): boolean {
  return !(target instanceof HTMLElement) || target.closest('button, a, [role="button"]') === null;
}

/** Проверка, что фокус на поле/ползунке (стрелки и буквы принадлежат контролу). */
function targetIsEditableOrSlider(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    target.closest('input, textarea, [contenteditable="true"], [role="slider"]') !== null
  );
}

/**
 * Вписанный размер видеокадра из метаданных (downscale-only) в полях контейнера
 * (`px-14 pt-16 pb-28` → 7rem по X, 11rem по Y). Задаёт `<video>` точный финальный
 * прямоугольник ещё до `loadedmetadata`, чтобы постер и ролик совпадали пиксель
 * в пиксель и видео не меняло размер при запуске (#1465).
 */
export function videoFrameStyle(
  width?: number | null,
  height?: number | null,
): CSSProperties | undefined {
  if (!width || width <= 0 || !height || height <= 0) return undefined;
  const ratio = width / height;
  return {
    width: `min(100%, calc((100vh - 11rem) * ${ratio}), ${Math.round(width)}px)`,
    aspectRatio: `${width} / ${height}`,
  };
}

/**
 * Видеокадр внутри сквозной медиа-галереи чата (#1465, модель Telegram):
 * автозапуск при перелистывании, клик по кадру — пуск/пауза, наша панель
 * `VideoControlBar` закреплена у нижней кромки строго по центру экрана
 * (не прыгает вверх-вниз при смене роликов разного разрешения). Стрелки
 * `←` / `→` НЕ перехватываются (они листают общую галерею), а перемотка
 * работает ползунком и клавишами `J` / `L` (±10 с, независимо от раскладки);
 * `K` / `Space` — пуск/пауза, `M` — звук, `↑` / `↓` — громкость ±5%.
 */
export function LightboxVideoFrame({
  attachment,
  controlsVisible,
  onSpeedOpenChange,
  onPoke,
  onPinHover,
}: {
  attachment: MessageAttachment;
  /** Видимость панели управления (синхронизирована с движением мыши в лайтбоксе). */
  controlsVisible: boolean;
  /** Сообщает лайтбоксу об открытом меню скорости, чтобы хром не прятался. */
  onSpeedOpenChange: (open: boolean) => void;
  /** Будит хром при действиях пользователя с плеером. */
  onPoke: () => void;
  /** Фиксирует видимость хрома, пока курсор удерживается над панелью управления. */
  onPinHover: (pinned: boolean) => void;
}) {
  const url = attachment.url ?? '';
  const frameStyle = videoFrameStyle(attachment.width, attachment.height);
  const hasFrameSize = Boolean(frameStyle);
  const playerRef = useRef<HTMLVideoElement>(null);
  const errorLinkRef = useRef<HTMLAnchorElement>(null);
  const [failed, setFailed] = useState(false);
  const [metadataReady, setMetadataReady] = useState(hasFrameSize);
  const [speedOpen, setSpeedOpen] = useState(false);
  const player = useVideoPlayer({ playerRef, src: url });

  // Сброс состояния ошибки и готовности геометрии строго при смене кадра.
  useEffect(() => {
    setFailed(false);
    setMetadataReady(hasFrameSize);
  }, [attachment.id, hasFrameSize, url]);

  // Ошибка воспроизведения — ставим фокус на ссылку скачивания.
  useEffect(() => {
    if (failed) errorLinkRef.current?.focus({ preventScroll: true });
  }, [failed]);

  // Снимаем hover-фиксацию и ставим видео на паузу при скрытии/размонтировании (`<Activity>`, В1 #1992).
  useEffect(() => {
    const video = playerRef.current;
    return () => {
      onPinHover(false);
      video?.pause();
    };
  }, [onPinHover, url]);

  // Глобальные медиа-клавиши активного видеокадра (кроме ArrowLeft/ArrowRight — они листают).
  useEffect(() => {
    if (failed) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      if (targetIsEditableOrSlider(event.target)) return;
      const video = playerRef.current;
      if (video && seekVideoByJLKey(video, event.code)) {
        event.preventDefault();
        onPoke();
        return;
      }
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        player.nudgeVolume(event.key === 'ArrowUp' ? VOLUME_STEP : -VOLUME_STEP);
        onPoke();
        return;
      }
      if (event.code === 'KeyK' || (event.key === ' ' && spaceBelongsToPlayer(event.target))) {
        event.preventDefault();
        player.togglePlay();
        onPoke();
        return;
      }
      if (event.code === 'KeyM') {
        event.preventDefault();
        player.toggleMute();
        onPoke();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [failed, onPoke, player]);

  const showBar = controlsVisible || !player.playing || speedOpen;

  return (
    <div className="relative z-0 flex size-full items-center justify-center px-14 pt-16 pb-28">
      {failed || !url ? (
        <div
          role="alert"
          className="max-w-md rounded-xl border border-neutral-600 bg-neutral-800/95 px-5 py-4 text-center text-sm leading-relaxed text-neutral-100"
          onClick={(event) => event.stopPropagation()}
        >
          {ui.chat.videoUnsupported}{' '}
          {url ? (
            <a
              ref={errorLinkRef}
              href={url}
              download={attachment.name}
              className="font-medium underline underline-offset-2 hover:no-underline"
            >
              {ui.files.download}
            </a>
          ) : null}
        </div>
      ) : (
        <>
          <video
            ref={playerRef}
            key={attachment.id}
            src={url}
            // Постер показываем только при известных габаритах видео (тогда постер и
            // ролик совпадают 1:1 в `frameStyle`). Без метаданных постер мог иметь
            // иной размер (до 800px) и вызывать скачок при старте видео.
            poster={frameStyle ? (attachment.thumbnailUrl ?? undefined) : undefined}
            style={frameStyle}
            autoPlay
            preload="auto"
            playsInline
            tabIndex={0}
            aria-label={attachment.name}
            className={cn(
              'min-h-0 max-h-full max-w-full cursor-pointer object-contain focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/60',
              !metadataReady && 'opacity-0',
            )}
            onLoadedMetadata={() => setMetadataReady(true)}
            onClick={(event) => {
              // Клик по видеокадру переключает паузу/пуск и не закрывает лайтбокс.
              event.stopPropagation();
              onPoke();
              player.togglePlay();
            }}
            onError={() => setFailed(true)}
          />
          {/* Панель видео закреплена у нижней кромки строго по центру экрана (модель
              Telegram, решение владельца 12.12.2026): не прыгает вверх-вниз при
              переключении между роликами разного разрешения. */}
          <div
            className={cn(
              'pointer-events-none fixed inset-x-0 bottom-4 z-20 flex justify-center px-6 transition-opacity duration-200',
              showBar ? 'opacity-100' : 'opacity-0',
            )}
            onFocusCapture={onPoke}
          >
            <div
              className={cn('w-full max-w-[24rem]', showBar && 'pointer-events-auto')}
              onMouseEnter={() => onPinHover(true)}
              onMouseLeave={() => onPinHover(false)}
            >
              <VideoControlBar
                player={player}
                onSpeedOpenChange={(open) => {
                  setSpeedOpen(open);
                  onSpeedOpenChange(open);
                }}
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
