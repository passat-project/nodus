import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { syncViewportOnTranscriptExpand } from './voice-transcript-scroll.js';

/** Максимальная высота видимой области текста при включённом скролле (px). */
const MAX_TRANSCRIPT_HEIGHT_PX = 320;

/**
 * Порог включения скролла (px) с запасом ~2 строк (+36 px):
 * текст до этого порога растёт динамически без `overflow-y-auto` — скроллбар
 * физически не появляется на коротких сообщениях и не «ездит на полмиллиметра».
 * При превышении порога сразу включается полноценный рабочий скролл.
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
}

/** Безопасное копирование строки в буфер обмена с fallback для не-HTTPS dev-контуров. */
async function copyTextToClipboard(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Переходим на резервный способ ниже.
  }
  try {
    const area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Раскрытый блок расшифровки голосового внутри пузыря (#1241):
 * монтируется условно (без layout-анимации `grid-rows`, чтобы `BubbleOutline`
 * и `useFeedWindow` пересчитывали геометрию ровно 1 раз без рывков и двойного
 * сворачивания). Появление текста — чистый композиторный fade-in (`opacity`).
 * До первого кадра (pre-paint `useLayoutEffect`) синхронно включает скролл
 * только для текстов выше `SCROLL_ACTIVATE_THRESHOLD_PX` и выравнивает ленту.
 */
export function VoiceTranscriptPanel({ id, text, mine }: VoiceTranscriptPanelProps) {
  const t = ui.chat.voiceTranscript;
  const [copied, setCopied] = useState(false);
  const [scrollable, setScrollable] = useState(false);
  const timerRef = useRef<number | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const scrollWrapRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLParagraphElement | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  /**
   * Pre-paint расчёт (ДО отрисовки кадра):
   * 1. Измеряет натуральную высоту `<p>` и сразу выставляет `max-h`/`overflowY`
   *    на DOM-обёртке, чтобы финальная высота пузыря была известна мгновенно;
   * 2. Выравнивает скролл ленты (`syncViewportOnTranscriptExpand`).
   */
  useLayoutEffect(() => {
    const textEl = textRef.current;
    const wrapEl = scrollWrapRef.current;
    const panelEl = panelRef.current;
    if (!textEl || !wrapEl || !panelEl) return;

    const applyMeasure = () => {
      const needScroll = textEl.scrollHeight > SCROLL_ACTIVATE_THRESHOLD_PX;
      // Применяем стиль сразу на DOM, чтобы замер `bubbleRect` ниже видел финальную высоту.
      wrapEl.style.maxHeight = needScroll ? `${MAX_TRANSCRIPT_HEIGHT_PX}px` : '';
      wrapEl.style.overflowY = needScroll ? 'auto' : '';
      wrapEl.style.paddingRight = needScroll ? '6px' : '';
      setScrollable(needScroll);
    };

    applyMeasure();
    syncViewportOnTranscriptExpand(panelEl);

    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(applyMeasure);
    observer.observe(textEl);
    return () => observer.disconnect();
  }, [text]);

  const handleCopy = useCallback(() => {
    void copyTextToClipboard(text).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        setCopied(false);
        timerRef.current = null;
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
      ref={panelRef}
      id={id}
      role="region"
      aria-label={t.regionLabel}
      className="mt-2 animate-in fade-in duration-150"
    >
      <div
        className={cn(
          'rounded-lg px-2.5 py-2',
          mine ? 'bg-bubble-out-accent/[0.09]' : 'bg-foreground/[0.04]',
        )}
      >
        <div
          ref={scrollWrapRef}
          data-scrollable={scrollable ? 'true' : 'false'}
          className={cn(scrollable ? 'max-h-[320px] overflow-y-auto pr-1.5' : undefined)}
        >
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
          <button type="button" onClick={handleCopy} className={actionButtonClass}>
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
  );
}
