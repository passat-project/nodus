// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { StrictMode, useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { resetAttentionForTests } from '../attention/attention-store.js';
import { FeedLayout, GAP, ROW_H, ResizeObserverStub, runFrames } from './feed-layout.js';
import { buildOffsets } from './feed-window-core.js';
import { nextWindowRange } from './feed-window-geometry.js';
import { blocksOf, ids, mountFeed, probe, resetFeed } from './feed-window.fixture.js';
import { fastJumpToEnd } from './scroll-jump.js';
import { useFeedResizeObserver } from './use-feed-window-observer.js';

/**
 * Покрытие навигации окна (`reveal`, `revealTail`, `fastJumpToEnd` auto),
 * прижатия к низу (`pinBottom`), гистерезиса `nextWindowRange` у краёв списка
 * и переподписки `useFeedResizeObserver` в StrictMode / при смене DOM-узла.
 */

const STEP = ROW_H + GAP;
const HEADER = 20 + GAP;
const atBlock = (index: number, screen = 0): number => HEADER + index * STEP - screen;
const domBlocks = (): (string | null)[] =>
  [...document.querySelectorAll('[data-feed-block]')].map((el) =>
    el.getAttribute('data-feed-block'),
  );

afterEach(() => {
  resetFeed();
  vi.restoreAllMocks();
});

describe('useFeedWindow — навигация, pinBottom и гистерезис краёв (#1133, #1134)', () => {
  it('reveal монтирует далёкую цель с запрошенным запасом и передаёт живой ряд в onReady', () => {
    const layout = new FeedLayout();
    const feed = mountFeed(layout, blocksOf(...ids(0, 300)));
    // Изначально смонтирован хвост — блока b20 нет в DOM.
    expect(domBlocks()).not.toContain('b20');
    const onReady = vi.fn();
    act(() => {
      const ok = probe.window!.reveal('b20', onReady, 1200);
      expect(ok).toBe(true);
    });
    expect(onReady).toHaveBeenCalledTimes(1);
    const mountedRow = onReady.mock.calls[0]?.[0] as HTMLElement;
    expect(mountedRow.getAttribute('data-message-id')).toBe('b20');
    expect(domBlocks()).toContain('b20');
    // С несуществующим id — false, onReady не зовётся.
    expect(probe.window!.reveal('missing-id', onReady)).toBe(false);
    expect(feed.viewport.scrollHeight).toBeGreaterThan(0);
  });

  it('revealTail и fastJumpToEnd(auto) монтируют хвост и докручивают до дна без flushSync-ошибок', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const layout = new FeedLayout();
    const feed = mountFeed(layout, blocksOf(...ids(0, 300)));
    // Уходим далеко вверх — хвост размонтирован.
    feed.scrollTo(atBlock(10));
    expect(probe.window!.isTailMounted()).toBe(false);

    act(() => {
      fastJumpToEnd(feed.viewport, probe.window!, 'auto');
    });

    expect(probe.window!.isTailMounted()).toBe(true);
    expect(domBlocks()).toContain('b299');
    const max = Math.max(0, feed.viewport.scrollHeight - layout.viewportHeight);
    expect(layout.scrollTop).toBe(max);
    // Никакого предупреждения React про flushSync внутри useLayoutEffect.
    const flushSyncWarnings = errorSpy.mock.calls.filter((args) =>
      args.some((arg) => typeof arg === 'string' && arg.includes('flushSync')),
    );
    expect(flushSyncWarnings).toHaveLength(0);
  });

  it('revealTail с расширенным запасом монтирует хвост с заданным overscan и зовёт onReady', () => {
    const layout = new FeedLayout();
    const feed = mountFeed(layout, blocksOf(...ids(0, 300)));
    feed.scrollTo(atBlock(5));
    expect(probe.window!.isTailMounted()).toBe(false);
    const onReady = vi.fn();
    act(() => {
      probe.window!.revealTail(onReady, 2000);
    });
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(probe.window!.isTailMounted()).toBe(true);
    expect(domBlocks().length).toBeGreaterThan(30);
  });

  it('pinBottom: рост последнего блока у самого низа удерживает scrollTop на дне, при открутке вверх — нет', () => {
    resetAttentionForTests();
    const layout = new FeedLayout();
    const feed = mountFeed(layout, blocksOf(...ids(0, 100)), undefined, false, true);
    const bottomBefore = Math.max(0, feed.viewport.scrollHeight - layout.viewportHeight);
    feed.scrollTo(bottomBefore);
    expect(layout.scrollTop).toBe(bottomBefore);

    // Последний блок вырос (реакции/правка) — ResizeObserver запускает проход геометрии.
    layout.extraOf.set('b99', 48);
    feed.resize();
    const bottomAfter = Math.max(0, feed.viewport.scrollHeight - layout.viewportHeight);
    expect(bottomAfter).toBe(bottomBefore + 48);
    expect(layout.scrollTop).toBe(bottomAfter);

    // Читатель открутил вверх — рост последнего блока больше не тянет к дну.
    const scrolledUp = bottomAfter - 200;
    feed.scrollTo(scrolledUp);
    layout.extraOf.set('b99', 96);
    feed.resize();
    expect(layout.scrollTop).toBe(scrolledUp);
  });

  it('nextWindowRange: у верхнего и нижнего края списка гистерезис не сбрасывается', () => {
    const count = 200;
    const offsets = buildOffsets(new Array<number>(count).fill(40), 12);
    const viewport = document.createElement('div');
    Object.defineProperty(viewport, 'clientHeight', { value: 600 });
    const snapshot = { offsets, header: 0, anchor: null, scrollTop: 0 };

    // Нижний край списка: range.end === count, сверху запас достаточный — скролл у низа не переставляет окно.
    viewport.scrollTop = (offsets[count] ?? 0) - 600;
    expect(nextWindowRange(viewport, count, { start: 150, end: count }, snapshot, 12, 900)).toBe(
      null,
    );

    // Верхний край списка: range.start === 0, снизу запас достаточный — скролл у верха не переставляет окно.
    viewport.scrollTop = 0;
    expect(nextWindowRange(viewport, count, { start: 0, end: 50 }, snapshot, 12, 900)).toBe(null);

    // Но если при range.end === count экран уехал высоко и исчерпал верхний запас — окно переставится.
    viewport.scrollTop = offsets[152] ?? 0;
    expect(
      nextWindowRange(viewport, count, { start: 150, end: count }, snapshot, 12, 900),
    ).not.toBeNull();
  });
});

describe('useFeedResizeObserver — StrictMode и перемонтирование узла (#1134)', () => {
  /** Тестовый хост наблюдателя, позволяющий подменить DOM-узел под тем же ключом. */
  function ObserverHost({ variant, onResize }: { variant: 'a' | 'b'; onResize: () => void }) {
    const blockEls = useRef(new Map<string, HTMLElement>());
    const setRef = (el: HTMLDivElement | null) => {
      if (el) blockEls.current.set('k1', el);
      else blockEls.current.delete('k1');
    };
    useFeedResizeObserver({
      keys: ['k1'],
      range: { start: 0, end: 1 },
      blockEls,
      onResize,
    });
    return variant === 'a' ? (
      <div key="node-a" data-variant="a" ref={setRef} />
    ) : (
      <div key="node-b" data-variant="b" ref={setRef} />
    );
  }

  it('в StrictMode подписывает стартовые блоки на живой экземпляр ResizeObserver', () => {
    const onResize = vi.fn();
    render(
      <StrictMode>
        <ObserverHost variant="a" onResize={onResize} />
      </StrictMode>,
    );
    const activeObservers = [...ResizeObserverStub.instances];
    expect(activeObservers).toHaveLength(1);
    const el = document.querySelector('[data-variant="a"]') as HTMLElement;
    expect(activeObservers[0]?.targets.has(el)).toBe(true);
    act(() => {
      activeObservers[0]?.callback();
      runFrames();
    });
    expect(onResize).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it('при перемонтировании DOM-узла под тем же ключом снимает старый и подписывает новый', () => {
    const onResize = vi.fn();
    const { rerender } = render(<ObserverHost variant="a" onResize={onResize} />);
    const observer = [...ResizeObserverStub.instances][0]!;
    const firstEl = document.querySelector('[data-variant="a"]') as HTMLElement;
    expect(observer.targets.has(firstEl)).toBe(true);

    rerender(<ObserverHost variant="b" onResize={onResize} />);
    const secondEl = document.querySelector('[data-variant="b"]') as HTMLElement;
    expect(secondEl).not.toBe(firstEl);
    expect(observer.targets.has(firstEl)).toBe(false);
    expect(observer.targets.has(secondEl)).toBe(true);
    cleanup();
  });
});
