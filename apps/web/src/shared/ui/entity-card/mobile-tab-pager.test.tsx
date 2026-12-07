// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MobileTabPager, type MobileTabItem } from './mobile-tab-pager.js';
import {
  computeSettleDuration,
  rubberBand,
  setIndicatorGeometry,
  shouldCommitSwipe,
  tabButtonRect,
} from './tab-pager-math.js';

/** Создаёт синтетический TouchEvent для jsdom-проверки свайпов пейджера. */
function makeTouchEvent(
  type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel',
  x: number,
  y: number,
  target: EventTarget,
  timeStamp = 100,
): Event {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  const point = { clientX: x, clientY: y, target };
  Object.defineProperty(ev, 'touches', {
    value: type === 'touchend' || type === 'touchcancel' ? [] : [point],
  });
  Object.defineProperty(ev, 'changedTouches', { value: [point] });
  Object.defineProperty(ev, 'timeStamp', { value: timeStamp });
  return ev;
}

describe('tab-pager-math', () => {
  it('rubberBand ограничивает ход упругим потолком и сохраняет знак', () => {
    expect(rubberBand(0)).toBe(0);
    expect(rubberBand(500)).toBeGreaterThan(15);
    expect(rubberBand(500)).toBeLessThanOrEqual(18);
    expect(rubberBand(-500)).toBeLessThan(-15);
  });

  it('shouldCommitSwipe фиксирует переход по порогу пути или быстрому флику, но не на краю', () => {
    expect(
      shouldCommitSwipe({
        edge: true,
        hasNeighbor: false,
        dir: 1,
        vx: -1,
        moved: 120,
        progress: 0.5,
      }),
    ).toBe(false);
    expect(
      shouldCommitSwipe({
        edge: false,
        hasNeighbor: true,
        dir: 1,
        vx: -0.1,
        moved: 120,
        progress: 0.3,
      }),
    ).toBe(true);
    expect(
      shouldCommitSwipe({
        edge: false,
        hasNeighbor: true,
        dir: 1,
        vx: -0.6,
        moved: 35,
        progress: 0.1,
      }),
    ).toBe(true);
    expect(
      shouldCommitSwipe({
        edge: false,
        hasNeighbor: true,
        dir: 1,
        vx: -0.05,
        moved: 20,
        progress: 0.05,
      }),
    ).toBe(false);
  });

  it('computeSettleDuration возвращает 260ms на краю и зажимает длительность в [260..340]', () => {
    expect(computeSettleDuration(390, 0.2, false, 0, true)).toBe(260);
    expect(computeSettleDuration(390, 0.9, true, -2, false)).toBe(260);
    expect(computeSettleDuration(390, 0.1, true, -0.1, false)).toBe(340);
  });

  it('tabButtonRect и setIndicatorGeometry безопасно работают с null и DOM-узлами', () => {
    expect(tabButtonRect(null, 0)).toBeNull();
    const strip = document.createElement('div');
    const tab = document.createElement('button');
    tab.setAttribute('role', 'tab');
    strip.appendChild(tab);
    expect(tabButtonRect(strip, 0)).toEqual({ left: 0, width: 0 });
    expect(tabButtonRect(strip, 5)).toBeNull();

    const ind = document.createElement('span');
    setIndicatorGeometry(null, 10, 40, 'none');
    setIndicatorGeometry(ind, 24, 80, 'none');
    expect(ind.style.transform).toBe('translate3d(24px, 0, 0)');
    expect(ind.style.width).toBe('80px');
    expect(ind.style.opacity).toBe('1');
  });
});

describe('MobileTabPager', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function Harness({ initial = 'a', onCloseFile }: { initial?: string; onCloseFile?: () => void }) {
    const [active, setActive] = useState(initial);
    const tabs: MobileTabItem[] = [
      { id: 'a', label: 'Задача' },
      { id: 'b', label: 'Чат', badge: 3 },
      { id: 'c', label: 'Файл.pdf', closable: true, onClose: onCloseFile },
    ];
    return (
      <MobileTabPager
        label="Вкладки карточки"
        tabs={tabs}
        activeId={active}
        onTabChange={setActive}
        renderPanel={(id) => <div data-testid={`content-${id}`}>Контент {id}</div>}
      />
    );
  }

  it('переключает вкладки тапом, сохраняет посещённые панели и закрывает файловую вкладку', () => {
    const onCloseFile = vi.fn();
    render(<Harness onCloseFile={onCloseFile} />);

    expect(screen.getByTestId('content-a')).toBeTruthy();
    expect(screen.getByText('3')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: /Чат/ }));
    expect(screen.getByRole('tab', { name: /Чат/ }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('content-b')).toBeTruthy();
    // Посещённая панель «a» остаётся смонтированной (keepMounted), но скрыта от взаимодействия.
    const panelA = document.querySelector('[data-tab-panel="a"]');
    expect(panelA?.getAttribute('aria-hidden')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: /Закрыть: Файл\.pdf/ }));
    expect(onCloseFile).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('tab', { name: /Чат/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('свайп влево показывает соседа с затемнением scrim и переключает вкладку после доводки', () => {
    vi.useFakeTimers();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    render(<Harness initial="a" />);

    const vp = document.querySelector<HTMLDivElement>('[data-tab-pager]')!;
    Object.defineProperty(vp, 'clientWidth', { configurable: true, value: 390 });

    act(() => {
      vp.dispatchEvent(makeTouchEvent('touchstart', 300, 200, vp, 100));
      window.dispatchEvent(makeTouchEvent('touchmove', 280, 200, vp, 120));
      window.dispatchEvent(makeTouchEvent('touchmove', 140, 200, vp, 160));
    });

    // Во время драга соседняя панель «b» подмонтирована и у обеих есть слой затемнения.
    expect(screen.getByTestId('content-b')).toBeTruthy();
    const scrimA = document.querySelector<HTMLElement>('[data-tab-panel="a"] [data-swipe-scrim]');
    const scrimB = document.querySelector<HTMLElement>('[data-tab-panel="b"] [data-swipe-scrim]');
    expect(Number(scrimA?.style.opacity)).toBeGreaterThan(0.2);
    expect(Number(scrimB?.style.opacity)).toBeLessThan(0.8);

    act(() => {
      window.dispatchEvent(makeTouchEvent('touchend', 120, 200, vp, 180));
      vi.advanceTimersByTime(400);
    });

    expect(screen.getByRole('tab', { name: /Чат/ }).getAttribute('aria-selected')).toBe('true');
    // После фиксации перехода временный inline opacity очищен (scrim вернулся к классу opacity-0).
    const activeScrim = document.querySelector<HTMLElement>(
      '[data-tab-panel="b"] [data-swipe-scrim]',
    );
    expect(activeScrim?.style.opacity).toBe('');
    expect(activeScrim?.className).toContain('opacity-0');
  });

  it('откатывает свайп при touchcancel и не переключает вкладку на краю', () => {
    vi.useFakeTimers();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    render(<Harness initial="a" />);

    const vp = document.querySelector<HTMLDivElement>('[data-tab-pager]')!;
    Object.defineProperty(vp, 'clientWidth', { configurable: true, value: 390 });

    // Свайп вправо на первой вкладке (край — упругое сопротивление, без переключения).
    act(() => {
      vp.dispatchEvent(makeTouchEvent('touchstart', 80, 200, vp, 100));
      window.dispatchEvent(makeTouchEvent('touchmove', 160, 200, vp, 140));
      window.dispatchEvent(makeTouchEvent('touchcancel', 160, 200, vp, 160));
      vi.advanceTimersByTime(350);
    });

    expect(screen.getByRole('tab', { name: /Задача/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('запускает короткий кросс-слайд при тапе на реальной ширине и очищает его после таймера', () => {
    vi.useFakeTimers();
    render(<Harness initial="a" />);

    const vp = document.querySelector<HTMLDivElement>('[data-tab-pager]')!;
    Object.defineProperty(vp, 'clientWidth', { configurable: true, value: 390 });

    // Повторный тап по уже активной вкладке ничего не перезапускает.
    fireEvent.click(screen.getByRole('tab', { name: /Задача/ }));
    expect(document.querySelectorAll('[data-swipe-scrim]').length).toBe(1);

    // Тап на соседнюю вкладку запускает анимацию ухода «a» и входа «b».
    act(() => {
      fireEvent.click(screen.getByRole('tab', { name: /Чат/ }));
    });
    expect(screen.getByRole('tab', { name: /Чат/ }).getAttribute('aria-selected')).toBe('true');
    const panelA = document.querySelector<HTMLElement>('[data-tab-panel="a"]');
    expect(panelA?.style.opacity).toBe('0');

    // По завершении таймера переход полностью очищает inline-стили и у входящей, и у ушедшей панели.
    act(() => {
      vi.advanceTimersByTime(320);
    });
    expect(panelA?.style.opacity).toBe('');
    expect(panelA?.style.transform).toBe('');
    const activeScrim = document.querySelector<HTMLElement>(
      '[data-tab-panel="b"] [data-swipe-scrim]',
    );
    expect(activeScrim?.style.opacity).toBe('');

    // Возврат тапом на исходную вкладку «a»: панель видна и после завершения анимации стили чисты.
    act(() => {
      fireEvent.click(screen.getByRole('tab', { name: /Задача/ }));
    });
    const panelB = document.querySelector<HTMLElement>('[data-tab-panel="b"]');
    expect(panelB?.style.opacity).toBe('0');
    act(() => {
      vi.advanceTimersByTime(320);
    });
    expect(screen.getByRole('tab', { name: /Задача/ }).getAttribute('aria-selected')).toBe('true');
    expect(panelA?.style.opacity).toBe('');
    expect(panelB?.style.opacity).toBe('');
  });

  it('при keepMounted=false размонтирует неактивные панели', () => {
    function Ephemeral() {
      const [active, setActive] = useState('a');
      return (
        <MobileTabPager
          label="Временные"
          tabs={[
            { id: 'a', label: 'Раз' },
            { id: 'b', label: 'Два' },
          ]}
          activeId={active}
          onTabChange={setActive}
          keepMounted={false}
          renderPanel={(id) => <div data-testid={`eph-${id}`}>{id}</div>}
        />
      );
    }
    render(<Ephemeral />);
    expect(screen.getByTestId('eph-a')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Два' }));
    expect(screen.queryByTestId('eph-a')).toBeNull();
    expect(screen.getByTestId('eph-b')).toBeTruthy();
  });
});
