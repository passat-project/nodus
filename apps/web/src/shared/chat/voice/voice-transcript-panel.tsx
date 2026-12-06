import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { copyTextToClipboard } from './voice-clipboard.js';
import { animateTranscriptPanel, transcriptRestHeight } from './voice-transcript-motion.js';

/** Максимальная высота видимой области текста при включённом скролле (px). */
const MAX_TRANSCRIPT_HEIGHT_PX = 320;

/**
 * Порог включения скролла (px) с запасом ~2 строк (+36 px):
 * текст до этого порога растёт динамически без `overflow-y-auto` — скроллбар
 * физически не появляется на коротких сообщениях и не «ездит на полмиллиметра».
 */
const SCROLL_ACTIVATE_THRESHOLD_PX = MAX_TRANSCRIPT_HEIGHT_PX + 36;

/** Длительность показа подтверждения «Скопировано» на кнопке копирования (мс). */
const COPIED_FEEDBACK_MS = 1_800;

/** Пропсы раскрываемого блока текста расшифровки внутри пузыря голосового. */
export interface VoiceTranscriptPanelProps {
  /** Идентификатор DOM-области для связи с `aria-controls` кнопки. */
  id: string;
  /** Непустой распознанный текст речи. */
  text: string;
  /** Своё (исходящее) или чужое (входящее) сообщение. */
  mine: boolean;
  /** Раскрыт ли блок в данный момент. */
  expanded: boolean;
}

/**
 * Плавно раскрывающийся блок расшифровки голосового внутри пузыря (#1241):
 * - отступ `pt-2` живёт ВНУТРИ анимируемого контейнера `height: 0 ↔ H`, поэтому
 *   при сворачивании нет «двойного схлопывания»;
 * - высота и ограничение скролла управляются императивно (без ререндеров в кадре);
 * - движение целиком ведёт `animateTranscriptPanel`: одна кривая для высоты и
 *   прокрутки ленты, лента на время анимации не вмешивается.
 */
export function VoiceTranscriptPanel({ id, text, mine, expanded }: VoiceTranscriptPanelProps) {
  const t = ui.chat.voiceTranscript;
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const outerRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLDivElement | null>(null);
  const scrollWrapRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLParagraphElement | null>(null);
  /** Отмена идущей анимации (новый клик посреди движения, размонтирование). */
  const cancelMotionRef = useRef<(() => void) | null>(null);
  const mountedRef = useRef(false);
  /** Актуальное `expanded` для наблюдателя размера (без переподписки). */
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      cancelMotionRef.current?.();
    };
  }, []);

  /**
   * Синхронно включает/выключает внутренний скролл прямо на DOM-узле без
   * `setState`, чтобы не вызывать лишний ререндер React в момент замера высоты.
   */
  const measureScrollable = useCallback(() => {
    const textEl = textRef.current;
    const wrapEl = scrollWrapRef.current;
    if (!textEl || !wrapEl) return;
    const needScroll = textEl.scrollHeight > SCROLL_ACTIVATE_THRESHOLD_PX;
    wrapEl.dataset.scrollable = needScroll ? 'true' : 'false';
    wrapEl.style.maxHeight = needScroll ? `${MAX_TRANSCRIPT_HEIGHT_PX}px` : '';
    wrapEl.style.overflowY = needScroll ? 'auto' : '';
    wrapEl.style.paddingRight = needScroll ? '6px' : '';
  }, []);

  /**
   * Следим за сменой размера текста (ресайз окна): пересчёт скролла и целой
   * высоты раскрытого блока в покое (во время анимации высотой владеет она).
   */
  useLayoutEffect(() => {
    const syncRestHeight = (): void => {
      measureScrollable();
      const outer = outerRef.current;
      const inner = innerRef.current;
      if (!outer || !inner || !expandedRef.current || outer.dataset.animating) return;
      const next = `${transcriptRestHeight(inner)}px`;
      if (outer.style.height !== next) outer.style.height = next;
    };
    syncRestHeight();
    const innerEl = innerRef.current;
    if (!innerEl || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(syncRestHeight);
    observer.observe(innerEl);
    return () => observer.disconnect();
  }, [text, measureScrollable]);

  /** Запуск анимации на смену `expanded`; первый маунт — сразу в покое. */
  useLayoutEffect(() => {
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!outer || !inner) return;

    cancelMotionRef.current?.();
    cancelMotionRef.current = null;

    if (!mountedRef.current) {
      mountedRef.current = true;
      outer.style.height = expanded ? `${transcriptRestHeight(inner)}px` : '0px';
      inner.style.opacity = expanded ? '1' : '0';
      return;
    }

    measureScrollable();
    cancelMotionRef.current = animateTranscriptPanel({ outer, inner }, expanded);
  }, [expanded, measureScrollable]);

  const handleCopy = useCallback(() => {
    void copyTextToClipboard(text).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, COPIED_FEEDBACK_MS);
    });
  }, [text]);

  const actionButtonClass = cn(
    'inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] leading-none font-medium transition-colors',
    'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
    mine
      ? 'text-bubble-out-accent hover:bg-bubble-out-accent/14'
      : 'text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground',
  );

  return (
    <div
      ref={outerRef}
      id={id}
      role="region"
      aria-label={t.regionLabel}
      aria-hidden={!expanded}
      className={cn('overflow-hidden', !expanded && 'pointer-events-none')}
    >
      <div ref={innerRef} className="pt-2">
        <div
          className={cn(
            'rounded-lg px-2.5 py-2',
            mine ? 'bg-bubble-out-accent/[0.09]' : 'bg-foreground/[0.04]',
          )}
        >
          <div ref={scrollWrapRef} data-scrollable="false">
            <p
              ref={textRef}
              className={cn(
                'text-sm leading-tight whitespace-pre-wrap wrap-anywhere select-text',
                mine ? 'text-bubble-out-foreground' : 'text-bubble-in-foreground',
              )}
            >
              {text}
            </p>
          </div>
          <div className="mt-1.5 flex items-center justify-start gap-2">
            <button
              type="button"
              tabIndex={expanded ? 0 : -1}
              onClick={handleCopy}
              className={actionButtonClass}
            >
              {copied ? (
                <Check className="size-3 shrink-0" strokeWidth={2.2} />
              ) : (
                <Copy className="size-3 shrink-0" strokeWidth={1.9} />
              )}
              <span>{copied ? t.copied : t.copy}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
