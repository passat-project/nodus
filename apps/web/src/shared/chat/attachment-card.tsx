import { Download, FileX2 } from 'lucide-react';
import type { MessageAttachment } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentDescription,
  AttachmentMedia,
  AttachmentTitle,
} from '@nodus/ui/components/attachment';

import { FileTypeIcon } from '../files/file-type-icon.js';
import { newTabClickOptions } from '../files/open-file-tab.js';
import { useViewerHost, type ViewerOpenOptions } from '../files/viewer-host.js';
import { formatBytes } from '../lib/format.js';
import { messageSurface } from './message-surface.js';
import { VideoPlayGlyph } from './video-play-glyph.js';

/**
 * Карточка вложения НА поверхности сообщения (#144, вердикт «как в Битриксе»
 * + #150, #1649): flat-карточка на тоне пузыря, ширина по содержимому
 * (`w-fit max-w-full`) — не меньше `min-w-40` из примитива и не шире колонки
 * пузыря/поста (`MessageAttachments` с `w-0 min-w-full` тянется на ширину
 * пузыря, но не раздувает узкий пузырь без текста сверх `CARD_LIST_W`).
 * Кнопка скачивания всегда справа от чипа файла (`flex-nowrap`), не улетает
 * к дальнему краю широкого пузыря при коротких названиях, на десктопе
 * скрыта до наведения/фокуса на область файла (`group-hover/attachment` /
 * `group-focus-within/attachment`, слот зарезервирован — чип не прыгает;
 * на мобильных видна всегда). Изображение в
 * карточном списке — с квадратной миниатюрой (механика Telegram для микса
 * «фото+файлы»). Клик: файл → просмотрщик (#138), изображение → лайтбокс
 * (onOpenImage). Скачивание — отдельной кнопкой справа (не качаем всё подряд
 * — боль владельца из спеки #138); при url=null слот зарезервирован
 * невидимой проставкой — карточка не меняет ширину.
 */
export function AttachmentCard({
  attachment,
  mine = false,
  onOpenImage,
  onOpenVideo,
}: {
  attachment: MessageAttachment;
  /** Чья поверхность сообщения (пузырь/пост) — тон вторичного текста. */
  mine?: boolean;
  /** Клик по карточке-изображению — открыть просмотрщик на этом вложении. */
  onOpenImage?: () => void;
  /** Клик по карточке-видео в чате — открыть сквозную медиа-галерею (#1465). */
  onOpenVideo?: () => void;
}) {
  const surface = messageSurface(mine);
  const viewer = useViewerHost();
  if (attachment.purged) {
    // Файл перемещён в корзину или удалён администратором (#1238):
    // некликабельная заглушка без 404 и без кнопки скачивания.
    return (
      <Attachment
        surface="flat"
        className="w-fit max-w-full flex-nowrap cursor-default items-center gap-2 opacity-75"
        aria-label={attachment.name}
      >
        <AttachmentMedia className="w-6 text-muted-foreground">
          <FileX2 className="size-5" strokeWidth={1.75} aria-hidden />
        </AttachmentMedia>
        <AttachmentContent>
          <AttachmentTitle title={attachment.name} className="line-through opacity-80">
            {attachment.name}
          </AttachmentTitle>
          <AttachmentDescription className={`tabular-nums ${surface.stripText}`}>
            {`${ui.chat.systemMessage.attachmentPurgedByAdmin} · ${formatBytes(attachment.size)}`}
          </AttachmentDescription>
        </AttachmentContent>
      </Attachment>
    );
  }
  const isImage = attachment.kind === 'image';
  const isVideo =
    attachment.kind === 'video' ||
    (attachment.kind === 'file' && attachment.mime.startsWith('video/'));
  const open = (options?: ViewerOpenOptions) => {
    if (isImage) {
      onOpenImage?.();
      return;
    }
    if (isVideo && onOpenVideo) {
      onOpenVideo();
      return;
    }
    viewer.open(
      {
        fileId: attachment.fileId,
        name: attachment.name,
        mime: attachment.mime,
        size: attachment.size,
        url: attachment.url,
        previewKind: attachment.previewKind,
        pdfUrl: attachment.pdfUrl,
      },
      options,
    );
  };
  return (
    <Attachment
      surface="flat"
      /* w-fit max-w-full flex-nowrap (#1649): чип тянется по названию в пределах
         ширины пузыря/поста, а кнопка скачивания остаётся справа у самого файла. */
      className="w-fit max-w-full flex-nowrap cursor-pointer items-center gap-2"
      role="button"
      tabIndex={0}
      aria-label={attachment.name}
      onClick={(event: React.MouseEvent) => open(newTabClickOptions(event))}
      onMouseDown={(event: React.MouseEvent) => {
        // Гасим автоскролл браузера по среднему клику для файлов-документов (#2012).
        if (
          event.button === 1 &&
          !isImage &&
          !isVideo &&
          !(event.target instanceof Element && event.target.closest('a'))
        ) {
          event.preventDefault();
        }
      }}
      onAuxClick={(event: React.MouseEvent) => {
        // Средний клик (колёсико) открывает документ в фоновой вкладке (#2012).
        if (
          event.button === 1 &&
          !isImage &&
          !isVideo &&
          !(event.target instanceof Element && event.target.closest('a'))
        ) {
          event.preventDefault();
          open({ newTab: true, background: true });
        }
      }}
      onKeyDown={(event: React.KeyboardEvent) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          open(newTabClickOptions(event));
        }
      }}
    >
      <AttachmentMedia className="w-6">
        {isImage ? (
          // Мини-превью карточки — только серверная миниатюра (#221):
          // оригинал в ленте не грузится, до готовности — нейтральный фон.
          attachment.thumbnailUrl ? (
            <img
              src={attachment.thumbnailUrl}
              alt=""
              loading="lazy"
              className="aspect-square w-6 rounded-sm object-cover"
            />
          ) : (
            <span className="aspect-square w-6 rounded-sm bg-muted" />
          )
        ) : isVideo ? (
          // Видео в смешанном наборе (рядом файл): квадратная миниатюра-постер
          // с play-значком (#250); без постера — иконка типа.
          <span className="relative block aspect-square w-6 overflow-hidden rounded-sm bg-muted">
            {attachment.thumbnailUrl ? (
              <img
                src={attachment.thumbnailUrl}
                alt=""
                loading="lazy"
                className="size-full object-cover"
              />
            ) : (
              <FileTypeIcon mime={attachment.mime} name={attachment.name} className="size-6" />
            )}
            {/* Play — по центру миниатюры, глиф с точным центрированием
                (#250, уточнение владельца 25.11.2026: на 14 px ручной сдвиг
                читался кривым). */}
            <span className="absolute inset-0 grid place-items-center">
              <span className="grid size-4 place-items-center rounded-full border border-white/25 bg-black/50 text-white">
                <VideoPlayGlyph className="size-3" />
              </span>
            </span>
          </span>
        ) : (
          <FileTypeIcon mime={attachment.mime} name={attachment.name} className="size-6" />
        )}
      </AttachmentMedia>
      <AttachmentContent>
        {/* Ширину ограничивает колонка пузыря/поста: в узком пузыре длинное имя
            обрезается, в широком помещается целиком (#1649). */}
        <AttachmentTitle title={attachment.name}>{attachment.name}</AttachmentTitle>
        <AttachmentDescription className={`tabular-nums ${surface.stripText}`}>
          {formatBytes(attachment.size)}
        </AttachmentDescription>
      </AttachmentContent>
      {!isImage ? (
        attachment.url ? (
          <AttachmentActions className="pointer-events-none opacity-0 transition-opacity group-hover/attachment:pointer-events-auto group-hover/attachment:opacity-100 group-focus-within/attachment:pointer-events-auto group-focus-within/attachment:opacity-100 max-md:pointer-events-auto max-md:opacity-100">
            <AttachmentAction
              asChild
              aria-label={ui.chat.download}
              className="text-current hover:bg-current/10 hover:text-current dark:hover:bg-current/10 dark:hover:text-current"
              onClick={(event: React.MouseEvent) => event.stopPropagation()}
            >
              <a href={attachment.url} download={attachment.name}>
                <Download />
              </a>
            </AttachmentAction>
          </AttachmentActions>
        ) : (
          /* Слот кнопки скачивания зарезервирован — карточка не меняет
             ширину, когда url подвязывается позже. */
          <span aria-hidden className="w-7 shrink-0" />
        )
      ) : null}
    </Attachment>
  );
}
