import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { planTranscriptExpandScroll, releaseFeedAutoScroll } from './voice-transcript-scroll.js';

/** Максимальная высота видимой области текста при включённом скролле (px). */
const MAX_TRANSCRIPT_HEIGHT_PX = 320;

/**
 * Порог включения скролла (px) с запасом ~2 строк (+36 px):
 * текст до этого порога растёт динамически без `overflow-y-auto` — скроллбар
 * физически не появляется на коротких сообщениях и не «ездит на полмиллиметра».
 */
const SCROLL_ACTIVATE_THRESHOLD_PX = MAX_TRANSCRIPT_HEIGHT_PX + 36;

/** Длительность плавной анимации раскрытия / сворачивания (мс). */
const EXPAND_DURATION_MS = 220;
const COLLAPSE_DURATION_MS = 170;

/** Длительность показа подтверждения «Скопировано» на кнопке копирования (мс). */
const COPIED_FEEDBACK_MS = 1_800;

/** Мягкое замедление для раскрытия (`easeOutCubic`) — ощущается как Битрикс/Telegram. */
function easeOutCubic(t: number): number {
  return 1 - (1 - t) ** 3;
}

/**
 * Чуть более собранная кривая для сворачивания (`easeOutQuad`):
 * закрывается до нуля чисто без длинного «хвоста в последний миллиметр».
 */
function easeOutQuad(t: number): number {
  return 1 - (1 - t) ** 2;
}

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
 * Плавно раскрывающийся блок расшифровки голосового внутри пузыря (#1241):
 * - отступ `pt-2` живёт ВНУТРИ анимируемого контейнера `height: 0 ↔ H`, поэтому
 *   при сворачивании нет «двойного схлопывания»;
 * - `height` и скролл-ограничение управляются императивно без конфликта с React
 *   props (никаких лишних ререндеров и перезаписей `style.height` в кадре);
 * - старт анимации берётся строго из timestamp первого кадра `rAF` (`progress ∈ [0, 1]`),
 *   что полностью исключает отрицательный первый кадр и «вздрагивание» ленты;
 * - на нижнем пузыре `snapToBottom` синхронно ведёт `scrollTop` к живому дну
 *   контейнера на каждом кадре — без пружинки и без финального допрыга.
 */
export function VoiceTranscriptPanel({ id, text, mine, expanded }: VoiceTranscriptPanelProps) {
  const t = ui.chat.voiceTranscript;
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const outerRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLDivElement | null>(null);
  const scrollWrapRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLParagraphElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const mountedRef = useRef(false);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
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

  /** Следим за сменой ширины текста (ресайз окна) для пересчёта скролла. */
  useLayoutEffect(() => {
    measureScrollable();
    const textEl = textRef.current;
    if (!textEl || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measureScrollable);
    observer.observe(textEl);
    return () => observer.disconnect();
  }, [text, measureScrollable]);

  /** Плавный `rAF`-драйвер раскрытия строго вниз и чистого сворачивания. */
  useLayoutEffect(() => {
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!outer || !inner) return;

    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }

    // Первый маунт — сразу в покое без анимации.
    if (!mountedRef.current) {
      mountedRef.current = true;
      outer.style.height = expanded ? 'auto' : '0px';
      inner.style.opacity = expanded ? '1' : '0';
      return;
    }

    measureScrollable();
    const reducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (expanded) {
      const startH = outer.getBoundingClientRect().height;
      // Точная дробная высота (важно при --ui-scale: 1.25 — без скачка на 'auto').
      const targetH = inner.getBoundingClientRect().height || inner.offsetHeight;
      const scrollPlan = planTranscriptExpandScroll(outer, targetH, EXPAND_DURATION_MS);

      if (reducedMotion || targetH <= startH + 0.5) {
        outer.style.height = 'auto';
        inner.style.opacity = '1';
        if (scrollPlan) {
          scrollPlan.viewport.scrollTop = scrollPlan.snapToBottom
            ? Math.max(0, scrollPlan.viewport.scrollHeight - scrollPlan.viewport.clientHeight)
            : scrollPlan.endScrollTop;
        }
        return;
      }

      outer.style.height = `${startH}px`;
      inner.style.opacity = '0';
      let startedAt: number | null = null;

      const step = (now: number) => {
        if (startedAt === null) startedAt = now;
        const progress = Math.max(0, Math.min(1, (now - startedAt) / EXPAND_DURATION_MS));
        const eased = easeOutCubic(progress);
        outer.style.height = `${startH + (targetH - startH) * eased}px`;
        inner.style.opacity = `${Math.min(1, progress * 1.4)}`;

        if (scrollPlan) {
          if (scrollPlan.snapToBottom) {
            // Привязка к живому дну на каждом кадре: в финале уже ровно в дне, без пружинки.
            const liveMax = Math.max(
              0,
              scrollPlan.viewport.scrollHeight - scrollPlan.viewport.clientHeight,
            );
            scrollPlan.viewport.scrollTop = liveMax - scrollPlan.initialBottomGap * (1 - eased);
          } else {
            scrollPlan.viewport.scrollTop =
              scrollPlan.startScrollTop +
              (scrollPlan.endScrollTop - scrollPlan.startScrollTop) * eased;
          }
        }

        if (progress < 1) {
          rafRef.current = window.requestAnimationFrame(step);
        } else {
          rafRef.current = null;
          outer.style.height = 'auto';
          inner.style.opacity = '1';
          if (scrollPlan?.snapToBottom) {
            scrollPlan.viewport.scrollTop = Math.max(
              0,
              scrollPlan.viewport.scrollHeight - scrollPlan.viewport.clientHeight,
            );
          }
        }
      };

      rafRef.current = window.requestAnimationFrame(step);
      return;
    }

    // Сворачивание: освобождаем ленту и сжимаем высоту `startH → 0px` одним движением.
    releaseFeedAutoScroll(outer, COLLAPSE_DURATION_MS);
    const startH = outer.getBoundingClientRect().height;
    if (reducedMotion || startH <= 0.5) {
      outer.style.height = '0px';
      inner.style.opacity = '0';
      return;
    }

    outer.style.height = `${startH}px`;
    let startedAt: number | null = null;

    const step = (now: number) => {
      if (startedAt === null) startedAt = now;
      const progress = Math.max(0, Math.min(1, (now - startedAt) / COLLAPSE_DURATION_MS));
      const eased = easeOutQuad(progress);
      const nextH = startH * (1 - eased);

      if (progress < 1 && nextH > 0.5) {
        outer.style.height = `${nextH}px`;
        inner.style.opacity = `${Math.max(0, 1 - progress * 1.35)}`;
        rafRef.current = window.requestAnimationFrame(step);
      } else {
        rafRef.current = null;
        outer.style.height = '0px';
        inner.style.opacity = '0';
      }
    };

    rafRef.current = window.requestAnimationFrame(step);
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
