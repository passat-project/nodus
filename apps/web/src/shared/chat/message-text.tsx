import { Fragment, useCallback, useMemo, type ReactNode } from 'react';

import {
  parseMentionSegments,
  type MentionSegment,
  type MessageTextFormat,
} from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { ENTITY_ID_PATTERN } from '../lib/entity-id.js';
import { RichTextView } from '../rich-text/rich-text-view.js';

import { parseEntityTokens, type EntityTokenSegment, type MessageSegment } from './entity-links.js';
import { httpUrlSegments } from './link-preview-card.js';
import { linkPreviewFor } from './link-previews.js';
import { MentionChip } from './mention-chip.js';
import { ReactionGlyph } from './reaction-glyph.js';
import { reactionAsset } from './reaction-presets.js';

type EntitySegment = Extract<MessageSegment, { kind: 'entity' }>;
export type ContentSegment = MentionSegment | EntitySegment;

/** Поиск канонических URI `portal://<вид>/<uuid>` вне кодовых блоков Markdown. */
const PORTAL_URI_RE = new RegExp(`portal://([a-z_]+)/(${ENTITY_ID_PATTERN})`, 'g');

/** Максимум уникальных сущностей, разворачиваемых сетевыми инлайн-ссылками
 *  в одном сообщении (защита от клиентской амплификации GET-запросов, #1412). */
const MAX_MESSAGE_ENTITY_LINKS = 10;
/** Максимум уникальных инлайн-ссылок в превью сообщения Ленты (`line-clamp-2`). */
const MAX_FEED_PREVIEW_ENTITY_LINKS = 3;
/** Максимум уникальных пассивных инлайн-ссылок в сниппете списка проектов/бесед. */
const MAX_LIST_PASSIVE_ENTITY_LINKS = 2;
/** Максимум уникальных инлайн-чипов сущностей в одной системной строке ленты (#1501). */
const MAX_SYSTEM_ENTITY_LINKS = 3;

/** Ключ сущности для дедупликации и лимитирования разворачиваемых ссылок. */
function entityKey(entity: string, id: string): string {
  return `${entity}:${id.toLowerCase()}`;
}

/**
 * Собирает множество первых `limit` уникальных зарегистрированных сущностей из токенов.
 * Чистая функция без мутаций во время рендера: гарантирует жёсткий потолок уникальных
 * сетевых запросов на сообщение/сниппет при повторных рендерах и повторах одной ссылки.
 */
function collectAllowedEntityKeysFromTokens(
  tokens: EntityTokenSegment[],
  limit: number,
): Set<string> {
  const allowed = new Set<string>();
  if (limit <= 0) return allowed;
  for (const token of tokens) {
    if (token.kind !== 'entity') continue;
    if (!linkPreviewFor(token.entity)) continue;
    allowed.add(entityKey(token.entity, token.id));
    if (allowed.size >= limit) break;
  }
  return allowed;
}

/** Удобная обёртка над `collectAllowedEntityKeysFromTokens` для сырой строки. */
function collectAllowedEntityKeys(text: string, limit: number): Set<string> {
  return collectAllowedEntityKeysFromTokens(parseEntityTokens(text), limit);
}

/**
 * Превращает голые `portal://<вид>/<uuid>` в Markdown-ссылки `[portal://...](?cards=...)`
 * вне fenced/inline code-блоков, чтобы `RichTextView` смог отрендерить их инлайн-ссылкой
 * на сущность прямо на исходном месте в тексте (в пределах `allowedKeys`).
 */
function linkifyPortalUrisInMarkdown(markdown: string, allowedKeys: Set<string>): string {
  if (!markdown.includes('portal://') || allowedKeys.size === 0) return markdown;
  // Разбиваем по fenced-блокам (``` или ~~~) и inline-коду (`...`), не трогая их содержимое.
  const parts = markdown.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g);
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) return part;
      return part.replace(PORTAL_URI_RE, (full, kind: string, id: string) =>
        allowedKeys.has(entityKey(kind, id)) ? `[${full}](?cards=${kind}:${id})` : full,
      );
    })
    .join('');
}

/**
 * Рендерит массив сегментов `parseEntityTokens` в виде инлайн-узлов:
 * подряд идущие `entity`-токены из одного URL (одинаковый `raw`, например стек
 * `?cards=project:...,task:...`) обрабатываются группой — если среди них есть
 * хотя бы одна разрешённая (в пределах `allowedKeys`) сущность, выводятся только
 * разрешённые инлайн-ссылки через пробел (единообразно с `renderAutoLink`),
 * иначе остаётся исходный URL через `renderText` без сетевых запросов.
 */
function renderEntityTokens(
  tokens: EntityTokenSegment[],
  keyPrefix: string,
  allowedKeys: Set<string>,
  renderText: (value: string, key: string) => ReactNode,
  passive = false,
): ReactNode[] {
  const nodes: ReactNode[] = [];

  for (let i = 0; i < tokens.length;) {
    const token = tokens[i]!;
    const key = `${keyPrefix}:${i}`;
    if (token.kind === 'text') {
      nodes.push(<Fragment key={key}>{renderText(token.value, key)}</Fragment>);
      i += 1;
      continue;
    }

    // Собираем всю группу entity-сегментов, порождённых одним исходным URL (`raw`).
    const group: Array<Extract<EntityTokenSegment, { kind: 'entity' }>> = [token];
    let j = i + 1;
    while (j < tokens.length) {
      const next = tokens[j]!;
      if (next.kind === 'entity' && next.raw === token.raw) {
        group.push(next);
        j += 1;
      } else {
        break;
      }
    }

    const allowed = group.filter(
      (item) =>
        allowedKeys.has(entityKey(item.entity, item.id)) &&
        linkPreviewFor(item.entity) !== undefined,
    );
    if (allowed.length > 0) {
      allowed.forEach((item, idx) => {
        const Preview = linkPreviewFor(item.entity);
        if (!Preview) return;
        const itemKey = `${key}:${idx}`;
        if (idx > 0) nodes.push(<Fragment key={`${itemKey}:sep`}> </Fragment>);
        nodes.push(<Preview key={itemKey} id={item.id} passive={passive} />);
      });
    } else {
      nodes.push(<Fragment key={key}>{renderText(token.raw, key)}</Fragment>);
    }
    i = j;
  }

  return nodes;
}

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

/**
 * Plain-текст с инлайн-ссылками на сущности портала (`?cards=task:...`, `portal://...`)
 * без markdown-разметки — для превью сообщений в «Ленте» проекта и списках (#1412):
 * сохраняет естественный перенос на 2+ строки внутри `line-clamp-2` и жёстко
 * ограничивает число сетевых инлайн-ссылок на сниппет.
 */
export function InlineEntityText({
  text,
  passive = false,
  maxLinks,
}: {
  text: string;
  passive?: boolean;
  /** Явный потолок разворачиваемых ссылок (по умолчанию 2 для списков, 3 для превью Ленты). */
  maxLinks?: number;
}) {
  const limit =
    maxLinks ?? (passive ? MAX_LIST_PASSIVE_ENTITY_LINKS : MAX_FEED_PREVIEW_ENTITY_LINKS);
  const tokens = useMemo(() => parseEntityTokens(text), [text]);
  const allowedKeys = useMemo(() => collectAllowedEntityKeys(text, limit), [text, limit]);

  if (allowedKeys.size === 0) return <>{text}</>;
  return <>{renderEntityTokens(tokens, 'et', allowedKeys, (value) => value, passive)}</>;
}

/**
 * Текст с автоссылками http(s) И инлайн-чипами сущностей портала (#1501):
 * для компактных системных строк (`SystemMessageRow`) — `portal://<вид>/<uuid>`
 * и `?cards=<вид>:<uuid>` разворачиваются через реестр `linkPreviewFor`,
 * обычные `https://...` остаются ссылками `UrlLink`. Потолок `maxLinks` (по
 * умолчанию 3) защищает от лишних GET-запросов превью (#1412).
 */
export function LinkifiedEntityText({
  text,
  maxLinks = MAX_SYSTEM_ENTITY_LINKS,
}: {
  text: string;
  maxLinks?: number;
}) {
  const tokens = useMemo(() => parseEntityTokens(text), [text]);
  const allowedKeys = useMemo(
    () => collectAllowedEntityKeysFromTokens(tokens, maxLinks),
    [tokens, maxLinks],
  );
  if (allowedKeys.size === 0) return <LinkifiedText text={text} />;
  return (
    <>
      {renderEntityTokens(tokens, 'let', allowedKeys, (value, key) =>
        renderPlainWithUrls(value, key),
      )}
    </>
  );
}

/** Одиночный эмодзи сообщения (#130, канон Telegram single-emoji): крупный
 *  живой глиф — анимированный WebP из набора реакций, если анимация есть,
 *  иначе крупный глиф шрифтом Noto Color Emoji. */
function SingleEmoji({ emoji }: { emoji: string }) {
  if (reactionAsset(emoji)) {
    return <ReactionGlyph emoji={emoji} className="size-11" />;
  }
  return <span className="text-4xl leading-none">{emoji}</span>;
}

/** Превращает обычный текстовый кусок в текст + `UrlLink` для внешних http(s)-ссылок. */
function renderPlainWithUrls(value: string, keyPrefix: string): ReactNode {
  return httpUrlSegments(value).map((piece, j) =>
    piece.kind === 'url' ? <UrlLink key={`${keyPrefix}:u:${j}`} url={piece.url} /> : piece.value,
  );
}

/** Inline-поток: текстовые куски (с автолинком http-ссылок), инлайн-ссылки
 *  на сущности (задачи, письма) и чипы упоминаний вперемешку.
 *  wrap-anywhere, не break-words (#277): пузырь `w-fit` + `overflow-hidden`,
 *  а авто-минимум flex-элемента = min-content текста; `anywhere` учитывает
 *  точки аварийного переноса — сплошное слово рвётся по границе пузыря. */
function InlineContent({
  segments,
  allowedKeys,
}: {
  segments: MentionSegment[];
  allowedKeys: Set<string>;
}) {
  return (
    <span className="whitespace-pre-wrap wrap-anywhere leading-tight">
      {segments.map((segment, i) =>
        segment.kind === 'mention' ? (
          <MentionChip key={i} id={segment.id} label={segment.label} />
        ) : (
          renderEntityTokens(
            parseEntityTokens(segment.value),
            `s:${i}`,
            allowedKeys,
            renderPlainWithUrls,
          )
        ),
      )}
    </span>
  );
}

/** Текст сообщения: межстрочный leading-tight (1.25 — плотность Telegram;
 *  вердикт #187 п.10). Ссылки на сущности (`portal://` и `?cards=`)
 *  зарегистрированных видов разворачиваются ИНЛАЙН прямо в потоке текста
 *  (значок типа + название + ховер-превью, #1412); `@упоминания-токены` —
 *  чипами персонального цвета (#176). */
export function MessageText({
  text,
  textFormat = 'plain',
}: {
  text: string;
  /** Формат текста сообщения (#720, ADR-0063): plain — старый plain-рендер;
   *  markdown — расширенный безопасный Markdown через единый RichTextView. */
  textFormat?: MessageTextFormat;
}) {
  // Упоминания — первыми: токен цельный, entity-ссылки ищутся в текстовых кусках.
  const segments = useMemo(() => parseMentionSegments(text), [text]);
  const allowedKeys = useMemo(
    () => collectAllowedEntityKeys(text, MAX_MESSAGE_ENTITY_LINKS),
    [text],
  );
  const renderMention = useCallback(
    (id: string, label: string) => <MentionChip id={id} label={label} />,
    [],
  );
  /** Подменяет сырую автоссылку на сущность в Markdown инлайн-компонентом из `linkPreviewFor`. */
  const renderAutoLink = useCallback(
    (href: string, label: string): ReactNode | null => {
      const isAutoUrl = label === href;
      const isPortalStub = href.startsWith('?cards=') && label.startsWith('portal://');
      if (!isAutoUrl && !isPortalStub) return null;

      const source = isPortalStub ? label : href;
      const tokens = parseEntityTokens(source);
      const allowed = tokens.filter(
        (t): t is Extract<EntityTokenSegment, { kind: 'entity' }> =>
          t.kind === 'entity' &&
          allowedKeys.has(entityKey(t.entity, t.id)) &&
          linkPreviewFor(t.entity) !== undefined,
      );
      if (allowed.length === 0) return null;

      return allowed.map((seg, idx) => {
        const Preview = linkPreviewFor(seg.entity);
        if (!Preview) return null;
        return (
          <Fragment key={`${seg.entity}:${seg.id}:${idx}`}>
            {idx > 0 ? ' ' : null}
            <Preview id={seg.id} />
          </Fragment>
        );
      });
    },
    [allowedKeys],
  );

  const hasMention = segments.some((s) => s.kind === 'mention');
  const single = isSingleEmoji(text) && !hasMention;

  if (single) {
    return (
      <span data-slot="message-text" className="inline-block">
        <SingleEmoji emoji={text.trim()} />
      </span>
    );
  }

  if (textFormat === 'markdown') {
    const preparedMarkdown = linkifyPortalUrisInMarkdown(text, allowedKeys);
    return (
      <span data-slot="message-text" className="inline-block max-w-full align-bottom">
        <RichTextView
          markdown={preparedMarkdown}
          density="chat"
          enableMentions
          renderMention={renderMention}
          renderAutoLink={renderAutoLink}
        />
      </span>
    );
  }

  return (
    <span data-slot="message-text" className="inline-block">
      <InlineContent segments={segments} allowedKeys={allowedKeys} />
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
