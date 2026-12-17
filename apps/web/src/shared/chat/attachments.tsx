import { useState } from 'react';
import type { ChatMessage, MessageAttachment } from '@nodus/contracts';

import { AttachmentCard } from './attachment-card.js';
import { AttachmentGallery, fitSingleBox, MEDIA_MAX_W } from './attachment-gallery.js';
import { useChatHostNavigation } from './chat-host.js';
import { galleryItemsFromMessage, isGalleryMediaAttachment } from './gallery-api.js';
import { ImageLightbox } from './image-lightbox.js';
import { useChatGalleryScope, useMediaLightboxStore } from './media-lightbox-store.js';
import { VoiceMessageBubble } from './voice/voice-message-bubble.js';
import { uiPx } from '../ui/ui-scale.js';

export type AttachmentLayout =
  | { mode: 'single'; media: MessageAttachment }
  | { mode: 'gallery'; media: MessageAttachment[] }
  | { mode: 'list'; items: MessageAttachment[] };

/** Минимальная ширина пузыря/поста с карточным списком вложений (#150, #1649):
 *  без длинного текста пузырь держит компактную ширину карточки, а с широким
 *  текстом может расти до потолка облака, чтобы не обрезать названия файлов. */
export const CARD_LIST_W = uiPx(300);
/** Пол колонки текста: карточка/медиа могут быть уже (маленькая картинка,
 *  микро-файл) — текст не должен сжиматься в иглу (Telegram msgMinWidth). */
const TEXT_COL_MIN = uiPx(240);
/** Пол читаемости строки меты у чистого изображения (без подписи/шапки):
 *  «изменено 01:38 ✓✓» не должна обрезаться краем узкого медиа-пузыря. */
export const MEDIA_META_FLOOR = uiPx(160);

/**
 * Режим показа вложений (#150, канон Telegram/Битрикс): галерея — ТОЛЬКО
 * когда вложения исключительно медиа (изображения и видео, #250); любой
 * файл в наборе «разбивает» галерею — весь набор (медиа и файлы) рендерится
 * карточным списком друг под другом, картинка/видео в нём — карточка с
 * квадратной миниатюрой. Чистая функция — unit-тест.
 */
export function attachmentsLayout(list: MessageAttachment[]): AttachmentLayout {
  // Стикер (#143) рендерится собственной веткой сообщения (без пузыря) —
  // из блока вложений исключён полностью.
  const items = list.filter((a) => a.kind !== 'sticker');
  // Удалённые администратором вложения (#1238) не попадают в медиа-галерею —
  // рендерятся карточкой-заглушкой без битых превью и 404.
  const media = items.filter((a) => !a.purged && (a.kind === 'image' || a.kind === 'video'));
  if (items.length > 0 && media.length === items.length) {
    return media.length === 1 ? { mode: 'single', media: media[0]! } : { mode: 'gallery', media };
  }
  return { mode: 'list', items };
}

/**
 * Ширина пузыря/карточки сообщения с вложениями (#187, медиа-стиль Telegram:
 * изображение = ЧАСТЬ пузыря, ширина изображения = ширина пузыря, боковых
 * полей у медиа нет — подпись/мета переносятся в блоках со своими полями).
 * Механика Telegram: у фото подпись переносится по ширине фото (captionw),
 * у документа — узкая карточка. Стилер ширины:
 * - single — бокс из габаритов (без апскейла мелкого, #150); пол — мета/текст;
 * - gallery — ширина сетки MEDIA_MAX_W;
 * - list (файлы/микс) — минимальная ширина пузыря CARD_LIST_W с полом
 *   колонки текста; при широком тексте пузырь растёт до своего максимума.
 * `hasTextColumn` (подпись/имя/цитата/пересылка) поднимает пол одиночного
 * изображения до TEXT_COL_MIN — текст не сжимается в иглу; чистое изображение
 * без текста ограничено только полом меты (узкий пузырь Telegram). `bare`
 * (#187 п.6, медиа без пузыря вообще: время — чип ПОВЕРХ картинки, полы не
 * нужны) — ширина строго по боксу медиа. Без вложений — null: пузырь w-fit
 * от текста. Чистая функция — unit-тест.
 */
export function mediaBubbleWidth(
  list: MessageAttachment[],
  opts: { hasTextColumn?: boolean; bare?: boolean } = {},
): number | null {
  const visible = list.filter((a) => a.kind !== 'sticker'); // стикер — без пузыря (#143)
  if (visible.length === 0) return null;
  const layout = attachmentsLayout(visible);
  if (layout.mode === 'single') {
    const w = fitSingleBox(layout.media.width, layout.media.height).width;
    if (opts.bare) return w;
    return Math.max(w, opts.hasTextColumn ? TEXT_COL_MIN : MEDIA_META_FLOOR);
  }
  if (layout.mode === 'gallery') return MEDIA_MAX_W;
  return Math.max(CARD_LIST_W, TEXT_COL_MIN);
}

/**
 * Вложения сообщения (грамматика Битрикс24, plan chat-attachments-plan.md):
 * блок ВЫШЕ текста пузыря (иначе аватар и хвостик отлипают к строке
 * вложений). Режим — `attachmentsLayout` (галерея только для «одних
 * картинок», микс — карточный список, #150); ширина колонки пузыря —
 * `mediaBubbleWidth` (карточка/медиа задаёт ширину, не текст). Изображения
 * и файлы разделены явно по `kind` контракта (не по mime).
 */
export function MessageAttachments({
  message,
  mine = false,
}: {
  message: ChatMessage;
  /** Чья поверхность сообщения (пузырь/пост) — тон вторичного текста карточек. */
  mine?: boolean;
}) {
  return <AttachmentBlock message={message} attachments={message.attachments} mine={mine} />;
}

/** Вложения как блок: та же грамматика и просмотрщики, что у сообщения —
 *  без зависимости от ChatMessage (внутренний хелпер MessageAttachments). */
function AttachmentBlock({
  message,
  attachments,
  mine = false,
}: {
  message: ChatMessage;
  attachments: MessageAttachment[];
  mine?: boolean;
}) {
  const galleryScope = useChatGalleryScope();
  const nav = useChatHostNavigation();
  const [openImageId, setOpenImageId] = useState<string | null>(null);
  if (attachments.length === 0) return null;
  const layout = attachmentsLayout(attachments);
  const listImages =
    layout.mode === 'list' ? layout.items.filter((a) => a.kind === 'image' && !a.purged) : [];
  const openIndex = openImageId ? listImages.findIndex((a) => a.id === openImageId) : -1;

  const openMediaItem = (item: MessageAttachment) => {
    if (galleryScope && isGalleryMediaAttachment(item)) {
      useMediaLightboxStore.getState().open({
        initialAttachmentId: item.id,
        initialItems: galleryItemsFromMessage(message),
        context: galleryScope,
        onNavigate: nav ? (cid, tid) => nav.openConversation(cid, tid) : undefined,
      });
      return;
    }
    if (item.kind === 'image') setOpenImageId(item.id);
  };

  return (
    <>
      {layout.mode === 'list' ? (
        // w-0 min-w-full (#1649): длинное имя файла не раздувает узкий пузырь
        // без текста сверх CARD_LIST_W, но растягивается на всю ширину широкого пузыря.
        <span className="flex w-0 min-w-full max-w-full flex-col gap-1">
          {layout.items.map((item) =>
            item.kind === 'voice' && !item.purged ? (
              <VoiceMessageBubble key={item.id} message={message} attachment={item} mine={mine} />
            ) : (
              <AttachmentCard
                key={item.id}
                attachment={item}
                mine={mine}
                onOpenImage={
                  item.kind === 'image' && !item.purged ? () => openMediaItem(item) : undefined
                }
                onOpenVideo={
                  galleryScope &&
                  !item.purged &&
                  (item.kind === 'video' ||
                    (item.kind === 'file' && item.mime.startsWith('video/')))
                    ? () => openMediaItem(item)
                    : undefined
                }
              />
            ),
          )}
        </span>
      ) : layout.mode === 'single' ? (
        <AttachmentGallery media={[layout.media]} message={message} />
      ) : (
        <AttachmentGallery media={layout.media} message={message} />
      )}
      {openIndex >= 0 ? (
        <ImageLightbox
          images={listImages}
          index={openIndex}
          onIndex={(index) => setOpenImageId(listImages[index]!.id)}
          onClose={() => setOpenImageId(null)}
        />
      ) : null}
    </>
  );
}
