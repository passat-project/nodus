import { memo, type CSSProperties, type ReactNode } from 'react';
import type { ChatMessage, MessageAttachment } from '@nodus/contracts';
import { Message, MessageAvatar, MessageContent } from '@nodus/ui/components/message';
import { cn } from '@nodus/ui/lib/utils';

import { useChatAlignment } from './chat-layout.js';
import { MessageAuthorAvatar } from './message-avatar.js';
import { MessageMeta } from './message-meta.js';
import { MessageReactions } from './chat-message.js';
import { useJumpStore } from './jump-store.js';
import { ReplyHeader } from './message-headers.js';
import { SelectRing } from './message-media-bubble.js';
import { ReactionPicker } from './reaction-picker.js';
import { StickerWindowTrigger } from './sticker-pack-window.js';

/**
 * Стикер-сообщение (#143, модель Telegram/Битрикс24): БЕЗ пузыря — крупный
 * глиф (прецеденты обхода пузыря: одиночный эмодзи #130, надгробие A5),
 * метка времени под ним; имя автора не выводится (канон Telegram), для AT —
 * sr-only как в обычных сообщениях без видимого имени. Клик по стикеру —
 * поповер пака (сетка + «Добавить пак», дистрибуция «из чата»).
 */

/** Вложение-стикер сообщения (kind='sticker') или undefined. */
export function stickerAttachmentOf(message: ChatMessage): MessageAttachment | undefined {
  return message.attachments.find((a) => a.kind === 'sticker');
}

/** Кегль стикера в ленте — единый для чатов и постов канала: ПОТОЛОК
 *  208 CSS px (≈260 экранных при ui-scale 1.25) — паритет Telegram Desktop
 *  (maxStickerSize 256px, research Exa; вердикт владельца 01.10 #175).
 *  Мягкие углы (#288, вердикт владельца 14.10): скругление CSS-клипом,
 *  файлы не обрабатываются. Именно MAX + block h-auto w-auto, а не
 *  фиксированный квадрат: бокс обнимает саму картинку до пикселя без
 *  inline-зазора снизу и без пустых полей object-contain (#1182). */
export const stickerFeedClass = 'block h-auto w-auto max-h-52 max-w-52 rounded-2xl object-contain';

/** Потолок стороны стикера в ленте (rem): совпадает с `max-w-52 max-h-52` (`13rem`). */
const STICKER_FEED_MAX_REM = 13;

/**
 * Резерв точного бокса стикера до загрузки первого байта WebM/WebP (#1611):
 * - сохраняет пропорции и потолок `13rem × 13rem` при любом `--ui-scale` чистым CSS
 *   (`min(Npx, K rem)` без апскейла мелких стикеров и без пустых полей `#1182`);
 * - полностью устраняет скачок `0 → 208 px`, из-за которого при открытии чата
 *   с непрочитанной гифкой/стикером лента оставляла плашку у низа, а стикер под сгибом.
 */
export function stickerFeedStyle(
  width?: number | null,
  height?: number | null,
): CSSProperties | undefined {
  if (!width || width <= 0 || !height || height <= 0) return undefined;
  if (width >= height) {
    const maxHeightRem = Number(((STICKER_FEED_MAX_REM * height) / width).toFixed(4));
    return {
      width: `min(${width}px, ${STICKER_FEED_MAX_REM}rem)`,
      height: `min(${height}px, ${maxHeightRem}rem)`,
    };
  }
  const maxWidthRem = Number(((STICKER_FEED_MAX_REM * width) / height).toFixed(4));
  return {
    width: `min(${width}px, ${maxWidthRem}rem)`,
    height: `min(${height}px, ${STICKER_FEED_MAX_REM}rem)`,
  };
}

/** Рендер одного стикера — в собственном модуле `sticker-glyph.ts` (#288:
 *  глиф нужен цитате ответа в message-headers без цикла импортов). */
import { StickerGlyph } from './sticker-glyph.js';
export { StickerGlyph } from './sticker-glyph.js';

/** Стикер-сообщение: глиф 208px + мета; ховер-реакции — та же механика,
 *  что у пузырей (group/bubble-контейнер для ReactionPicker). */
export const StickerMessageView = memo(function StickerMessageView({
  message,
  attachment,
  mine,
  avatarSlot = 'avatar',
  reactionsHidden = false,
  reactionsRow,
  receiptsHidden = false,
  children,
}: {
  message: ChatMessage;
  attachment: MessageAttachment;
  mine: boolean;
  /** Слот аватара: 'avatar' — свой (вне серий); 'none' — колонку держит
   *  grid серии (message-run.tsx, #164). */
  avatarSlot?: 'avatar' | 'none';
  reactionsHidden?: boolean;
  /** Замена ряда реакций (карточки избранного: личные метки — #215). */
  reactionsRow?: ReactNode;
  /** Витрина «Избранного» (#215): мета «просмотрено» выключена. */
  receiptsHidden?: boolean;
  /** Пилюля реакций хозяина (ReactionPicker / пилюля личных меток). */
  children?: ReactNode;
}) {
  const align = useChatAlignment();
  const atEnd = mine && align === 'both';
  const meta = attachment.sticker ?? null;
  const hasReactionsRow = reactionsRow !== undefined || message.reactions.length > 0;
  return (
    <Message align={atEnd ? 'end' : 'start'} className="group/msg">
      {/* Аватар автора — ВИДИМЫЙ (вердикт владельца 30.09: «скидываются
          анонимно»): стикер = обычное сообщение, авторство видно всегда. */}
      {avatarSlot === 'avatar' ? (
        <MessageAvatar className="overflow-visible">
          <MessageAuthorAvatar author={message.author} mine={mine} />
        </MessageAvatar>
      ) : null}
      <MessageContent>
        {/* Имя стикер НЕ показывает никогда (канон Telegram) — sr-only автор
            обязателен ВСЕГДА, включая слот с видимым аватаром (валидатор
            #164: иначе стикер вне серии терял атрибуцию, которую пузырь
            там же имеет). */}
        <span className="sr-only">{message.author.displayName}: </span>
        {/* w-fit: колонка по ширине глифа (не на всю строку ленты) — иначе
            мета/реакции убегают к правому краю экрана (ревизия 30.09).
            data-slot обязателен: MessageContent прижимает вправо (align=end,
            «По обе стороны») только детей с data-slot — без него стикер
            оставался слева при аватаре справа (баг-вердикт 30.09, #164). */}
        <span data-slot="sticker-message" className="flex w-fit flex-col">
          {/* Ряд «глиф + цитата» (#297, ревизия владельца 15.10, модель
              Telegram): цитата СПРАВА от глифа (у своих — слева, row-reverse),
              ВНЕ контура выделения и с зазором: цитата не растягивает строку
              стикера и не уводит якорь реакций от глифа. */}
          <span className={cn('flex w-fit items-start gap-1.5', atEnd && 'flex-row-reverse')}>
            {/* Обёртка тела стикера (#1182): размер строго равен размеру самой
                картинки (0px padding и 0px border), поэтому рамка выделения
                (SelectRing + media-shield поверх, единый стиль с MediaMessage)
                идёт ровно по границе изображения, а ховер-пилюля реакций и
                «Ответить» сидят вплотную на углах картинки. */}
            <span className="group/bubble relative flex w-fit flex-col">
              <span
                data-slot="sticker-body"
                className="relative flex w-fit flex-col overflow-hidden rounded-2xl"
              >
                <StickerWindowTrigger message={message} attachment={attachment} plate={false}>
                  <StickerGlyph
                    url={attachment.url ?? ''}
                    mime={attachment.mime}
                    alt={meta ? `${meta.packTitle} ${meta.emojis.join(' ')}` : undefined}
                    className={stickerFeedClass}
                    style={stickerFeedStyle(attachment.width, attachment.height)}
                  />
                </StickerWindowTrigger>
                <span
                  aria-hidden
                  data-slot="media-shield"
                  className="pointer-events-none absolute inset-0"
                />
                <SelectRing className="rounded-2xl" />
              </span>
              {/* Метка времени стикера — ТОЛЬКО по ховеру и СБОКУ глифа снизу
                  (Telegram; вердикт владельца 15.10): под глифом её пересекал
                  кружок реакций. Пилюля на подложке — читаема и над низким
                  глифом, и рядом с цитатой. pointer-events-none — не мешает
                  ховеру панели реакций. */}
              <span
                className={cn(
                  // Правее кружка реакций (пилюля торчит за край на 12dp):
                  // ml/mr-3.5 = 14dp — метка не пересекает кружок (репорт
                  // владельца 15.10, ревизия 2). Заливка-пилюля как в
                  // Telegram — читается на любом фоне ленты.
                  'pointer-events-none absolute bottom-1 z-10 rounded-full bg-muted/80 px-2 opacity-0 transition-opacity duration-150 group-hover/bubble:opacity-100',
                  atEnd ? 'right-full mr-3.5' : 'left-full ml-3.5',
                )}
              >
                <MessageMeta
                  message={message}
                  onFilled={false}
                  ticks={mine}
                  noReceipts={receiptsHidden}
                />
              </span>
              {reactionsHidden
                ? null
                : (children ?? <ReactionPicker message={message} atEnd={atEnd} />)}
            </span>
            {/* Цитата ответа (#288/#1182): связь стикер-ответ видима; клик —
                прыжок с подсветкой. Ширина фикс w-40, длинное обрезается;
                стоит В ПОТОКЕ рядом с глифом, верхняя кромка совпадает с
                верхней кромкой глифа (внешних паддингов у стикера нет). */}
            {message.reply ? (
              <span className="w-40 shrink-0">
                <ReplyHeader
                  reply={message.reply}
                  onFilled={mine}
                  onClick={() => {
                    const reply = message.reply;
                    if (reply)
                      useJumpStore
                        .getState()
                        .request(message.conversationId, reply.id, message.threadRootId);
                  }}
                />
              </span>
            ) : null}
          </span>
          {/* Чипы реакций — под картинкой с минимальным зазором (#1182:
              рендерятся только при наличии реакций/слота, без пустого mt-1). */}
          {hasReactionsRow ? (
            <span
              className={cn(
                'mt-1 flex w-fit items-end gap-2',
                atEnd && 'flex-row-reverse self-end',
              )}
            >
              {reactionsRow ?? <MessageReactions message={message} onFilled={false} />}
            </span>
          ) : null}
        </span>
      </MessageContent>
    </Message>
  );
});
