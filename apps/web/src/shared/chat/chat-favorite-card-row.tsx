import {
  ChevronDown,
  FileText,
  Image as ImageIcon,
  Mic,
  Smile,
  Star,
  Tag,
  Video,
  Zap,
} from 'lucide-react';
import { useState } from 'react';
import {
  stripMentionTokens,
  stripRichTextToPlain,
  ui,
  type FavoriteCard,
  type MessageAttachment,
} from '@nodus/contracts';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';
import { toast } from 'sonner';

import { formatTime, shortPersonName } from '../lib/format.js';
import { FavoriteLabelChips, TAG_MORE, TAG_QUICK } from './favorite-labels.js';
import { useRemoveFavorite, useUpdateFavorite } from './favorites-api.js';
import { MentionSnippet } from './mention-chip.js';
import { ReactionGlyph } from './reaction-glyph.js';

/** Максимальное число личных меток на одной закладке (совпадает с контрактом). */
const LABEL_LIMIT = 20;

/**
 * Подбирает компактную иконку и подпись для вложений карточки избранного.
 * Показывает первое значимое вложение (или количество, если их несколько),
 * чтобы карточка в узкой колонке 300 px оставалась читаемой.
 */
function summarizeAttachments(attachments: MessageAttachment[]) {
  if (attachments.length === 0) return null;
  const first = attachments[0]!;
  const extra = attachments.length - 1;
  const suffix = extra > 0 ? ` +${extra}` : '';
  if (first.kind === 'image') {
    return {
      Icon: ImageIcon,
      label: `${ui.chat.searchAttachImage}${suffix}`,
    };
  }
  if (first.kind === 'video') {
    return {
      Icon: Video,
      label: `${ui.chat.searchAttachVideo}${suffix}`,
    };
  }
  if (first.kind === 'voice') {
    return {
      Icon: Mic,
      label: `${ui.chat.voice}${suffix}`,
    };
  }
  if (first.kind === 'sticker') {
    return {
      Icon: Smile,
      label: `${ui.chat.searchAttachSticker}${suffix}`,
    };
  }
  return {
    Icon: FileText,
    label: `${first.name || ui.chat.searchAttachFile}${suffix}`,
  };
}

/**
 * Подготавливает текст карточки к компактному превью: для `markdown` снимает
 * разметку и токены упоминаний (`stripRichTextToPlain`), а для исторического
 * `plain` сохраняет токены упоминаний для пассивных чипов `MentionSnippet`.
 */
function previewText(card: FavoriteCard): string {
  const raw = card.text.trim();
  if (!raw) return '';
  if (card.textFormat === 'markdown') {
    return stripRichTextToPlain(raw).trim();
  }
  return raw;
}

/**
 * Строит компактную доступную подпись для aria-label карточки.
 */
function cardJumpLabel(card: FavoriteCard): string {
  const author = shortPersonName(card.author.displayName);
  const plain =
    card.textFormat === 'markdown'
      ? stripRichTextToPlain(card.text).trim()
      : stripMentionTokens(card.text).trim();
  const base = plain ? `${author}: ${plain.slice(0, 80)}` : author;
  return `${ui.chat.showInChat} — ${base}`;
}

/**
 * Компактная карточка избранного сообщения внутри правой панели беседы.
 * Внешний `<article>` разделяет кликабельную область перехода к оригиналу
 * и нижний ряд действий (личные эмодзи-метки и снятие звезды), чтобы не
 * вкладывать `<button>` в `<button>`.
 */
export function ChatFavoriteCardRow({
  card,
  labels,
  onJump,
}: {
  /** Серверная карточка избранного сообщения. */
  card: FavoriteCard;
  /** Актуальный состав личных эмодзи-меток (с учётом оптимистичных правок). */
  labels: string[];
  /** Прыжок к оригиналу в открытой ленте или треде слева. */
  onJump: () => void;
}) {
  const remove = useRemoveFavorite();
  const update = useUpdateFavorite();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const attachmentSummary = summarizeAttachments(card.attachments);
  const text = previewText(card);

  /** Переключает выбранную личную эмодзи-метку на карточке. */
  function toggleLabel(emoji: string) {
    const has = labels.includes(emoji);
    if (!has && labels.length >= LABEL_LIMIT) {
      toast(ui.chat.favoriteLabelLimit);
      return;
    }
    update.mutate({
      messageId: card.messageId,
      body: {
        labels: has ? labels.filter((item) => item !== emoji) : [...labels, emoji],
      },
    });
  }

  return (
    <article
      data-chat-favorite-card={card.messageId}
      className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-background/60 p-2.5 transition-colors hover:border-border hover:bg-accent/40"
    >
      {/* Основная кликабельная зона — быстрый переход к сообщению в чате. */}
      <button
        type="button"
        onClick={onJump}
        aria-label={cardJumpLabel(card)}
        className="flex w-full cursor-pointer flex-col gap-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <div className="flex items-center gap-1.5 text-xs">
          {card.urgent ? (
            <Zap
              className="size-[0.7rem] shrink-0 text-primary"
              fill="currentColor"
              strokeWidth={0}
              aria-hidden
            />
          ) : null}
          <span className="min-w-0 flex-1 truncate font-medium text-foreground">
            {shortPersonName(card.author.displayName)}
          </span>
          {card.threadRootId ? (
            <span className="shrink-0 text-[11px] text-muted-foreground">
              {ui.chat.vaultInThread}
            </span>
          ) : null}
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
            {formatTime(card.createdAt)}
          </span>
        </div>

        {attachmentSummary ? (
          <div className="flex items-center gap-1.5 text-xs text-foreground/80">
            <attachmentSummary.Icon
              className="size-[0.7rem] shrink-0 text-muted-foreground"
              strokeWidth={1.75}
              aria-hidden
            />
            <span className="min-w-0 truncate">{attachmentSummary.label}</span>
          </div>
        ) : null}

        {text ? (
          <div className="line-clamp-3 text-xs leading-relaxed text-muted-foreground">
            <MentionSnippet text={text} />
          </div>
        ) : null}
      </button>

      {/* Нижняя строка: личные эмодзи-метки слева и снятие звезды справа. */}
      <div className="flex items-center justify-between gap-2 pt-0.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
          <FavoriteLabelChips labels={labels} messageId={card.messageId} />
          <Popover
            open={pickerOpen}
            onOpenChange={(next) => {
              setPickerOpen(next);
              if (!next) setExpanded(false);
            }}
          >
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label={ui.chat.favoriteLabelsTitle}
                title={ui.chat.favoriteLabelsTitle}
                className={cn(
                  'inline-flex h-[1.2rem] shrink-0 cursor-pointer items-center justify-center gap-1 rounded-full bg-muted/70 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
                  labels.length === 0 ? 'px-2' : 'w-[1.2rem]',
                )}
              >
                <Tag className="size-[0.6rem] shrink-0" strokeWidth={1.75} aria-hidden />
                {labels.length === 0 ? <span>{ui.chat.favoritesAddLabel}</span> : null}
              </button>
            </PopoverTrigger>
            <PopoverContent
              side="bottom"
              align="start"
              sideOffset={4}
              collisionPadding={8}
              className="w-auto max-w-[16rem] rounded-xl p-1.5"
            >
              <div className="flex flex-wrap items-center gap-1">
                {(expanded ? [...TAG_QUICK, ...TAG_MORE] : TAG_QUICK).map((emoji) => {
                  const active = labels.includes(emoji);
                  return (
                    <button
                      key={emoji}
                      type="button"
                      aria-pressed={active}
                      aria-label={emoji}
                      onClick={() => toggleLabel(emoji)}
                      className={cn(
                        'inline-flex size-[1.6rem] cursor-pointer items-center justify-center rounded-lg transition-colors',
                        active ? 'bg-info-soft/70 ring-1 ring-info/40' : 'hover:bg-accent',
                      )}
                    >
                      <ReactionGlyph emoji={emoji} className="size-4" />
                    </button>
                  );
                })}
                {!expanded ? (
                  <button
                    type="button"
                    aria-label={ui.chat.moreReactions}
                    title={ui.chat.moreReactions}
                    onClick={() => setExpanded(true)}
                    className="inline-flex size-[1.6rem] cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <ChevronDown className="size-[0.8rem]" strokeWidth={1.75} />
                  </button>
                ) : null}
              </div>
            </PopoverContent>
          </Popover>
        </div>

        <button
          type="button"
          onClick={() => remove.mutate(card.messageId)}
          disabled={remove.isPending}
          aria-label={ui.chat.unfavorite}
          title={ui.chat.unfavorite}
          className="inline-flex size-[1.2rem] shrink-0 cursor-pointer items-center justify-center rounded-full text-info transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
        >
          <Star className="size-[0.7rem]" fill="currentColor" strokeWidth={0} />
        </button>
      </div>
    </article>
  );
}
