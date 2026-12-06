import { useCallback, useMemo } from 'react';

import {
  parseMentionSegments,
  type MentionSegment,
  type MessageTextFormat,
} from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { RichTextView } from '../rich-text/rich-text-view.js';

import { parseEntityLinks, type MessageSegment } from './entity-links.js';
import { httpUrlSegments } from './link-preview-card.js';
import { linkPreviewFor } from './link-previews.js';
import { MentionChip } from './mention-chip.js';
import { ReactionGlyph } from './reaction-glyph.js';
import { reactionAsset } from './reaction-presets.js';

type EntitySegment = Extract<MessageSegment, { kind: 'entity' }>;
export type ContentSegment = MentionSegment | EntitySegment;

/** Гиперссылка в тексте пузыря: подчёркнутый стальной синий (--info — канон
 *  ссылок продукта, text-info+underline как в диалогах); на СВОЁМ цветном
 *  пузыре — цвет текста пузыря (канон Telegram: весь текст своего пузыря
 *  единым цветом, иначе акцент-на-акцент не читается). */
function UrlLink({ url }: { url: string }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => e.stopPropagation()}
      title={url}
      className={cn(
        'text-info wrap-anywhere underline underline-offset-2 hover:underline',
        'group-data-[variant=default]/bubble:text-bubble-out-foreground',
      )}
    >
      {url}
    </a>
  );
}

/** Текст с автоссылками http(s) без упоминаний и превью — описания и
 *  результаты задач (#311): те же ссылки, что в пузыре, клик по ссылке не
 *  всплывает к хосту (правка описания по клику не открывается). */
export function LinkifiedText({ text }: { text: string }) {
  return (
    <>
      {httpUrlSegments(text).map((piece, i) =>
        piece.kind === 'url' ? <UrlLink key={i} url={piece.url} /> : piece.value,
      )}
    </>
  );
}

/** Есть ли в тексте карточки-превью сущностей (portal://ссылки)? Хосты меты
 *  времени переключают раскладку: flex-col текст с превью не дружит с
 *  inline-спейсером MetaCorner — там мета строкой ниже (#187 раунд 5). */
export function hasEntityPreviews(text: string): boolean {
  return parseEntityLinks(text).some(
    (s) => s.kind === 'entity' && linkPreviewFor(s.entity) !== undefined,
  );
}

/** Текст сообщения: межстрочный leading-tight (1.25 — плотность Telegram;
 *  вердикт #187 п.10: 1.375 (#181) читался просторнее телеграма). Ссылки
 *  на сущности (portal:// и deep-link ?cards=) ЗАРЕГИСТРИРОВАННЫХ видов
 *  заменяются карточкой-превью (сырая ссылка из текста убирается —
 *  пересылка писем запрещена, вместо неё ссылка, вердикт владельца
 *  22.09.2026); @упоминания-токены `@[текст](user:id)` — чипами
 *  персонального цвета (#176); без превью и чипов — сырой текст. */
/** Одиночный эмодзи сообщения (#130, канон Telegram single-emoji): крупный
 *  живой глиф — анимированный WebP из набора реакций, если анимация есть,
 *  иначе крупный глиф шрифтом Noto Color Emoji. */
function SingleEmoji({ emoji }: { emoji: string }) {
  if (reactionAsset(emoji)) {
    return <ReactionGlyph emoji={emoji} className="size-11" />;
  }
  return <span className="text-4xl leading-none">{emoji}</span>;
}

/** Inline-поток: текстовые куски (с автолинком ссылок) и чипы упоминаний
 *  вперемешку (entity-URI уже вырезаны — их заменяют карточки ниже).
 *  wrap-anywhere, не break-words (#277): пузырь `w-fit` + `overflow-hidden`,
 *  а авто-минимум flex-элемента = min-content текста; MDN overflow-wrap: у
 *  `break-word` точки аварийного переноса НЕ учитываются в min-content —
 *  сплошная строка без пробелов растягивала слой до своей ширины, и клип
 *  пузыря её обрезал; `anywhere` учитывает — слово рвётся по границе пузыря.
 *  Ссылки этого же файла живут на wrap-anywhere с #212 (та же механика). */
function InlineContent({ segments }: { segments: MentionSegment[] }) {
  return (
    <span className="whitespace-pre-wrap wrap-anywhere leading-tight">
      {segments.map((segment, i) =>
        segment.kind === 'mention' ? (
          <MentionChip key={i} id={segment.id} label={segment.label} />
        ) : (
          httpUrlSegments(segment.value).map((piece, j) =>
            piece.kind === 'url' ? <UrlLink key={`${i}:${j}`} url={piece.url} /> : piece.value,
          )
        ),
      )}
    </span>
  );
}

export function MessageText({
  text,
  textFormat = 'plain',
}: {
  text: string;
  /** Формат текста сообщения (#720, ADR-0063): plain — старый plain-рендер;
   *  markdown — расширенный безопасный Markdown через единый RichTextView. */
  textFormat?: MessageTextFormat;
}) {
  // Упоминания — первыми: токен цельный, entity-ссылки ищутся в текстовых
  // кусках между чипами (токен не может содержать portal://).
  const segments = useMemo(() => parseMentionSegments(text), [text]);
  const entities = useMemo(
    () =>
      segments.flatMap((s): EntitySegment[] =>
        s.kind === 'text'
          ? parseEntityLinks(s.value).filter(
              (e): e is EntitySegment =>
                e.kind === 'entity' && linkPreviewFor(e.entity) !== undefined,
            )
          : [],
      ),
    [segments],
  );
  const renderMention = useCallback(
    (id: string, label: string) => <MentionChip id={id} label={label} />,
    [],
  );
  // Строка без превью-карточек: сырой текст + чипы (portal:// неизвестных
  // видов остаётся текстом — прежняя семантика).
  const inlineRaw = segments;
  const single =
    isSingleEmoji(text) && entities.length === 0 && !segments.some((s) => s.kind === 'mention');

  if (single) {
    return (
      <span data-slot="message-text" className="inline-block">
        <SingleEmoji emoji={text.trim()} />
      </span>
    );
  }

  if (textFormat === 'markdown') {
    if (entities.length === 0) {
      return (
        <span data-slot="message-text" className="inline-block max-w-full align-bottom">
          <RichTextView
            markdown={text}
            density="chat"
            enableMentions
            renderMention={renderMention}
          />
        </span>
      );
    }
    const strippedMarkdown = segments
      .map((s) =>
        s.kind === 'mention'
          ? `@[${s.label}](user:${s.id})`
          : parseEntityLinks(s.value)
              .map((e) => (e.kind === 'text' ? e.value : ''))
              .join(''),
      )
      .join('')
      .trim();

    return (
      <span data-slot="message-text" className="flex min-w-0 flex-col gap-1.5">
        {strippedMarkdown ? (
          <RichTextView
            markdown={strippedMarkdown}
            density="chat"
            enableMentions
            renderMention={renderMention}
          />
        ) : null}
        {entities.map((segment) => {
          const Preview = linkPreviewFor(segment.entity);
          return Preview ? (
            <Preview key={`${segment.entity}:${segment.id}`} id={segment.id} />
          ) : null;
        })}
      </span>
    );
  }

  if (entities.length === 0) {
    return (
      <span data-slot="message-text" className="inline-block">
        <InlineContent segments={inlineRaw} />
      </span>
    );
  }

  // Есть карточки-превью: entity-URI вырезаются из текста, карточки — ниже.
  const inline = segments.flatMap((s): MentionSegment[] =>
    s.kind === 'mention'
      ? [s]
      : parseEntityLinks(s.value).map((e): MentionSegment =>
          e.kind === 'text' ? e : { kind: 'text', value: '' },
        ),
  );
  const visibleText = inline
    .filter((s) => s.kind === 'text')
    .map((s) => s.value)
    .join('')
    .trim();

  return (
    <span data-slot="message-text" className="flex min-w-0 flex-col gap-1.5">
      {visibleText || inline.some((s) => s.kind === 'mention') ? (
        <InlineContent segments={inline} />
      ) : null}
      {entities.map((segment) => {
        const Preview = linkPreviewFor(segment.entity);
        return Preview ? <Preview key={`${segment.entity}:${segment.id}`} id={segment.id} /> : null;
      })}
    </span>
  );
}

/** Ровно один эмодзи-кластер в тексте (без пробелов/прочих символов)?
 *  Графемную сегментацию заменяет прагматика пилота: ZWJ-последовательность
 *  (учёный = человек+микроскоп) — ОДИН кластер; два отдельных эмодзи — уже
 *  два (канон Telegram single-emoji только для одного). */
export function isSingleEmoji(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 1 || trimmed.length > 24) return false;
  const eachPartIsPictographic = (part: string) =>
    [...part.replace(/[️]/gu, '')].every((ch) => /\p{Extended_Pictographic}/u.test(ch));
  // Без ZWJ допустим РОВНО один пиктографический символ (плюс VS16);
  // ZWJ-цепочка — один кластер, если каждая её часть пиктографическая.
  if (!trimmed.includes('‍')) {
    const chars = [...trimmed.replace(/[️]/gu, '')];
    return chars.length === 1 && /\p{Extended_Pictographic}/u.test(chars[0]!);
  }
  return trimmed.split('‍').every(eachPartIsPictographic);
}
