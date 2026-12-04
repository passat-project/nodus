import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { followTranscriptExpand } from './voice-transcript-scroll.js';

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
  /** Раскрыт ли блок в данный момент. */
  expanded: boolean;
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
 * Раскрываемый блок расшифровки голосового внутри пузыря (#1241):
 * обёртка смонтирована постоянно (`grid-rows-[0fr] ↔ grid-rows-[1fr]`) для
 * плавной CSS-анимации с первого клика без рывков высоты (канон `nodus-ui-style`).
 * Высота подстраивается динамически под текст без скроллбара; при превышении
 * `SCROLL_ACTIVATE_THRESHOLD_PX` сразу включается полноценный скролл внутри
 * капсулы, а плеер сверху и «Копировать» снизу остаются на месте.
 */
export function VoiceTranscriptPanel({ id, text, mine, expanded }: VoiceTranscriptPanelProps) {
  const t = ui.chat.voiceTranscript;
  const [copied, setCopied] = useState(false);
  const [scrollable, setScrollable] = useState(false);
  const timerRef = useRef<number | null>(null);
  const textRef = useRef<HTMLParagraphElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const wasExpandedRef = useRef(false);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  /**
   * При раскрытии (`false → true`) фиксируем текущую позицию пузыря и
   * сопровождаем анимацию: верхние/средние пузыри остаются ровно под курсором
   * (даже при активном `pinBottom` после F5), а самые нижние плавно
   * докручиваются до полного показа текста без «недокрута».
   */
  useLayoutEffect(() => {
    const prev = wasExpandedRef.current;
    wasExpandedRef.current = expanded;
    if (!expanded || prev) return;
    const panelEl = panelRef.current;
    if (!panelEl) return;
    const bubbleEl = panelEl.closest<HTMLElement>('[data-slot="bubble"]') ?? panelEl.parentElement;
    const anchorTop = bubbleEl?.getBoundingClientRect().top ?? 0;
    return followTranscriptExpand(panelEl, anchorTop);
  }, [expanded]);

  /** Замер натуральной высоты `<p>` для точного включения скролла без ложных срабатываний. */
  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el) return;
    const measure = () => {
      const naturalHeight = el.scrollHeight;
      setScrollable(naturalHeight > SCROLL_ACTIVATE_THRESHOLD_PX);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, expanded]);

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
      aria-hidden={!expanded}
      className={cn(
        'grid transition-[grid-template-rows,opacity,margin] duration-200 ease-out',
        expanded
          ? 'mt-2 grid-rows-[1fr] opacity-100'
          : 'pointer-events-none mt-0 grid-rows-[0fr] opacity-0',
      )}
    >
      <div className="min-h-0 overflow-hidden">
        <div
          className={cn(
            'rounded-lg px-2.5 py-2',
            mine ? 'bg-bubble-out-accent/[0.09]' : 'bg-foreground/[0.04]',
          )}
        >
          <div className={cn(scrollable ? 'max-h-[320px] overflow-y-auto pr-1.5' : undefined)}>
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
