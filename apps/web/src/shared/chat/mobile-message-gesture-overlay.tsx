import { Reply } from 'lucide-react';
import { cn } from '@nodus/ui/lib/utils';

import { ReactionGlyph } from './reaction-glyph.js';
import { REACTION_BASE } from './reaction-presets.js';
import { MESSAGE_SURFACE_SELECTOR } from './mobile-message-sheet.js';

/** Порог смещения влево для срабатывания быстрого ответа (px). */
export const SWIPE_TRIGGER_PX = 54;
/** Максимальное резиновое дотягивание после порога (px). */
const SWIPE_OVERDRAG_PX = 22;

/** Интерактивные элементы внутри пузыря, по которым двойной тап не ставит реакцию. */
const DOUBLE_TAP_INTERACTIVE_SELECTOR =
  'button, a, input, textarea, select, [contenteditable="true"], [role="button"], video, audio, [data-thread-strip]';

/** Мягкое резиновое затухание смещения влево после прохождения порога ответа. */
export function computeSwipeReplyOffset(rawDx: number): number {
  if (rawDx >= 0) return 0;
  const dist = Math.abs(rawDx);
  if (dist <= SWIPE_TRIGGER_PX) return -dist;
  const over = dist - SWIPE_TRIGGER_PX;
  return -(SWIPE_TRIGGER_PX + SWIPE_OVERDRAG_PX * (1 - Math.exp(-over / 45)));
}

/** Проверяет, подходит ли точка касания/клика для быстрой реакции двойным тапом по пузырю. */
export function isDoubleTapSurface(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (!target.closest(MESSAGE_SURFACE_SELECTOR)) return false;
  if (target.closest(DOUBLE_TAP_INTERACTIVE_SELECTOR)) return false;
  return true;
}

/** Кривая упругого возврата пузыря (единый канон мобильных поверхностей). */
export const SWIPE_SPRING_EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';

/** Короткая виброотдача на поддерживаемых мобильных браузерах (безопасно игнорирует отказ). */
export function triggerHaptic(ms: number): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(ms);
    }
  } catch {
    // На части браузеров вибрация может быть отключена политикой.
  }
}

/** Применяет кадр 60fps свайпа к DOM-элементам содержимого пузыря и индикатора ответа. */
export function applySwipeDomFrame(
  content: HTMLElement | null,
  indicator: HTMLElement | null,
  offset: number,
  nowArmed: boolean,
): void {
  const progress = Math.min(1, Math.abs(offset) / SWIPE_TRIGGER_PX);
  if (content) {
    content.style.transition = 'none';
    content.style.willChange = 'transform';
    content.style.transform = `translate3d(${offset}px, 0, 0)`;
  }
  if (indicator) {
    indicator.style.transition = 'none';
    indicator.style.opacity = String(Math.min(1, progress * 1.25));
    const scale = nowArmed ? 1.12 : 0.65 + progress * 0.35;
    indicator.style.transform = `translateY(-50%) scale(${scale.toFixed(3)})`;
    indicator.dataset.armed = nowArmed ? 'true' : 'false';
  }
}

/** Сбрасывает (мгновенно или с упругой анимацией) DOM-состояние свайпа. */
export function clearSwipeDomFrame(
  content: HTMLElement | null,
  indicator: HTMLElement | null,
  animate: boolean,
): void {
  if (content) {
    content.style.transition = animate ? `transform 220ms ${SWIPE_SPRING_EASE}` : '';
    content.style.transform = animate ? 'translate3d(0, 0, 0)' : '';
    if (!animate) content.style.willChange = '';
  }
  if (indicator) {
    indicator.style.transition = animate
      ? `opacity 180ms ${SWIPE_SPRING_EASE}, transform 180ms ${SWIPE_SPRING_EASE}`
      : '';
    indicator.style.opacity = '0';
    indicator.style.transform = 'translateY(-50%) scale(0.65)';
    indicator.dataset.armed = 'false';
  }
}

/** Визуальный слой мобильного свайп-ответа и вспышки быстрой реакции поверх строки сообщения. */
export function MobileMessageGestureOverlay({
  indicatorRef,
  burstKey,
  showSwipeIndicator,
}: {
  indicatorRef: React.RefObject<HTMLSpanElement | null>;
  burstKey: number;
  showSwipeIndicator: boolean;
}) {
  return (
    <>
      {showSwipeIndicator ? (
        <span
          ref={indicatorRef}
          aria-hidden="true"
          data-swipe-reply-indicator=""
          data-armed="false"
          style={{ opacity: 0, transform: 'translateY(-50%) scale(0.65)' }}
          className={cn(
            'pointer-events-none absolute top-1/2 right-1.5 z-10 flex size-8 items-center justify-center rounded-full border border-border/70 bg-card/95 text-muted-foreground shadow-sm transition-colors',
            'data-[armed=true]:border-primary data-[armed=true]:bg-primary data-[armed=true]:text-primary-foreground',
          )}
        >
          <Reply className="size-4" strokeWidth={2} />
        </span>
      ) : null}
      {burstKey > 0 ? (
        <span
          key={burstKey}
          aria-hidden="true"
          data-double-tap-burst=""
          className="pointer-events-none absolute top-1/2 left-1/2 z-20 flex size-12 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-card/90 shadow-md ring-1 ring-border/60 animate-in zoom-in-75 fade-in duration-200"
        >
          <ReactionGlyph emoji={REACTION_BASE} className="size-8 text-2xl" />
        </span>
      ) : null}
    </>
  );
}
