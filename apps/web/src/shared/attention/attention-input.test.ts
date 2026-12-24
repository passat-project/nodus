// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPointerMoveFilter, matchesPushOpenTarget } from './attention-input.js';
import {
  getAttention,
  isPushImmediateReadActive,
  isPushTargetMismatch,
  isUserActive,
  markPushOpenInteraction,
  markUserInteraction,
  resetAttentionForTests,
  setShellFocused,
  startAttentionTracking,
  USER_ACTIVE_WINDOW_MS,
} from './attention-store.js';

/** Собирает объект события `pointermove` с заданным флагом `isTrusted` (jsdom не даёт менять его на `MouseEvent`). */
function fakePointerMove(
  x: number,
  y: number,
  options: { isTrusted?: boolean; pointerType?: string } = {},
): Event {
  return {
    type: 'pointermove',
    isTrusted: options.isTrusted ?? true,
    pointerType: options.pointerType ?? 'mouse',
    clientX: x,
    clientY: y,
  } as unknown as Event;
}

describe('attention-store: живое движение мыши и переход по пушу (#1844)', () => {
  beforeEach(() => {
    resetAttentionForTests();
  });

  afterEach(() => {
    resetAttentionForTests();
    vi.useRealTimers();
  });

  it('фильтр pointermove отсекает синтетику (isTrusted=false) и микровибрацию, но принимает живое движение ≥ 24 px', () => {
    expect(USER_ACTIVE_WINDOW_MS).toBe(60_000);
    const filter = createPointerMoveFilter();

    // Синтетические события (`isTrusted === false`) всегда игнорируются (ADR-0038).
    expect(filter.accept(fakePointerMove(100, 100, { isTrusted: false }), 1_000)).toBe(false);
    expect(filter.accept(fakePointerMove(200, 200, { isTrusted: false }), 2_000)).toBe(false);

    // Первый доверенный pointermove только ставит опорную точку (не будит чтение).
    expect(filter.accept(fakePointerMove(100, 100), 3_000)).toBe(false);
    // Микровибрация 10 px (< 24 px) игнорируется.
    expect(filter.accept(fakePointerMove(110, 100), 3_600)).toBe(false);
    // Живое движение ≥ 24 px продлевает активность.
    expect(filter.accept(fakePointerMove(140, 100), 4_200)).toBe(true);
    // Внутри окна троттла 500 мс повторные кадры игнорируются.
    expect(filter.accept(fakePointerMove(200, 100), 4_400)).toBe(false);
    // Touch-события пропускаются (их обрабатывает touchstart).
    expect(filter.accept(fakePointerMove(300, 100, { pointerType: 'touch' }), 5_000)).toBe(false);

    // В DOM-подписке синтетический dispatchEvent (`isTrusted === false`) не обновляет lastInputAt.
    resetAttentionForTests({ lastInputAt: 0, focused: true });
    const stop = startAttentionTracking();
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 10, clientY: 10 }));
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 200, clientY: 200 }));
    expect(getAttention().lastInputAt).toBe(0);
    stop();
  });

  it('markPushOpenInteraction снимает рассинхрон фокуса/простоя, защищает от Alt+Tab и изолирует чужие беседы', () => {
    vi.useFakeTimers();
    resetAttentionForTests({
      focused: false,
      shellFocused: false,
      shellVisible: false,
      systemActive: false,
      lastInputAt: 0,
    });

    markPushOpenInteraction({ conversationId: 'conv-B', threadRootId: null });
    expect(isUserActive()).toBe(true);
    expect(isPushImmediateReadActive({ conversationId: 'conv-B', threadRootId: null })).toBe(true);
    expect(isPushImmediateReadActive({ conversationId: 'conv-A', threadRootId: null })).toBe(false);
    expect(isPushTargetMismatch('conv-A', null)).toBe(true);
    expect(isPushTargetMismatch('conv-B', 'root-1')).toBe(true);
    expect(isPushTargetMismatch('conv-B', null)).toBe(false);
    expect(matchesPushOpenTarget(null, 'conv-A', null)).toBe(true);

    // Кратковременный blur от закрытия окна попапа с мгновенным возвратом в grace-окне не ломает активность.
    vi.advanceTimersByTime(100);
    setShellFocused(false);
    expect(isUserActive()).toBe(false);
    setShellFocused(true);
    expect(isUserActive()).toBe(true);

    // Быстрый Alt+Tab в пределах grace-окна (через 500 мс) + пассивный возврат фокуса позже (через 5 с)
    // НЕ восстанавливает userActive без нового ввода (защита от фантомного прочтения, ADR-0038).
    vi.advanceTimersByTime(400);
    setShellFocused(false);
    expect(isUserActive()).toBe(false);
    vi.advanceTimersByTime(5_000);
    setShellFocused(true);
    expect(isUserActive()).toBe(false);

    // Клик по попапу задачи/письма (`markUserInteraction({ wakeShell: true })`) снимает рассинхрон фокуса/простоя.
    resetAttentionForTests({
      focused: false,
      shellFocused: false,
      systemActive: false,
      lastInputAt: 0,
    });
    markUserInteraction({ wakeShell: true });
    expect(isUserActive()).toBe(true);
  });
});
