// @vitest-environment jsdom
import { useRef } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DayBubble,
  MIN_SPINNER_VISIBLE_MS,
  resolveDayBubble,
  type DayBubbleMarker,
} from './day-bubble.js';
import { DAY_PILL_CLASS, DayChip } from './day-chip.js';

/** Плавающая дата (#997, модель Telegram): единый стиль с DayChip, прилипание
 *  без дубля, push-up на смене дня, граница пакета без ложного чипа,
 *  синхронный MutationObserver окна и мгновенный спиннер слева (минимум 300 мс). */

const rect = (top: number, bottom: number): DOMRect =>
  ({
    top,
    bottom,
    left: 0,
    right: 600,
    width: 600,
    height: bottom - top,
    x: 0,
    y: top,
    toJSON: () => ({}),
  }) as DOMRect;

/** Описание инлайн-чипа даты в тестовом стенде. */
interface ChipSpec {
  label: string;
  top: number;
  bottom: number;
}

/** Описание маркера дня блока окна (`[data-feed-day]`) в тестовом стенде. */
interface BlockMarkerSpec {
  label: string;
  top: number;
}

function Harness({
  chips,
  markers = [],
  loading = false,
  hasMore = false,
}: {
  chips: ChipSpec[];
  markers?: BlockMarkerSpec[];
  loading?: boolean;
  hasMore?: boolean;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  return (
    <div>
      <div
        data-testid="viewport"
        ref={(el) => {
          viewportRef.current = el;
          if (el) el.getBoundingClientRect = () => rect(0, 600);
        }}
      >
        <div data-slot="message-scroller-content">
          {markers.map((marker) => (
            <div
              key={`block-${marker.label}-${marker.top}`}
              data-feed-day={marker.label}
              ref={(el) => {
                if (el) el.getBoundingClientRect = () => rect(marker.top, marker.top + 300);
              }}
            />
          ))}
          {chips.map((chip) => (
            <div
              key={chip.label}
              data-testid={`chip-${chip.label}`}
              data-day-chip=""
              data-day-label={chip.label}
              ref={(el) => {
                if (el) el.getBoundingClientRect = () => rect(chip.top, chip.bottom);
              }}
            />
          ))}
        </div>
      </div>
      <DayBubble viewportRef={viewportRef} loading={loading} hasMore={hasMore} />
    </div>
  );
}

const chip = (label: string, top: number, bottom: number): DayBubbleMarker => ({
  label,
  isChip: true,
  top,
  bottom,
});

const blockDay = (label: string, top: number): DayBubbleMarker => ({
  label,
  isChip: false,
  top,
  bottom: top,
});

beforeEach(() => {
  // rAF-троттл хука: в jsdom планируем в таймер, чтобы тесты работали синхронно с act/timers.
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) =>
    window.setTimeout(() => cb(performance.now()), 0),
  );
  vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('resolveDayBubble', () => {
  it('пусто — даты нет', () => {
    expect(resolveDayBubble([], 0)).toEqual({
      label: null,
      hiddenChipIndex: -1,
      pushOffsetY: 0,
    });
  });

  it('чип целиком выше вьюпорта — дата показана, скрывать некого', () => {
    expect(resolveDayBubble([chip('5 сентября', -100, -76)], 0)).toEqual({
      label: '5 сентября',
      hiddenChipIndex: -1,
      pushOffsetY: 0,
    });
  });

  it('чип ниже линии прилипания — плашки нет; на линии top-2 (scrollTop=0) — уже ведётся плашкой без подмены', () => {
    expect(resolveDayBubble([chip('5 сентября', 16, 40)], 0).label).toBeNull();
    expect(resolveDayBubble([chip('5 сентября', 8, 32)], 0)).toEqual({
      label: '5 сентября',
      hiddenChipIndex: 0,
      pushOffsetY: 0,
    });
  });

  it('чип пересёк линию прилипания (top < stickyTop) — плашка перехватывает и скрывает инлайн-чип', () => {
    expect(resolveDayBubble([chip('5 сентября', 4, 28)], 0)).toEqual({
      label: '5 сентября',
      hiddenChipIndex: 0,
      pushOffsetY: 0,
    });
    expect(resolveDayBubble([chip('5 сентября', -10, 14)], 0)).toEqual({
      label: '5 сентября',
      hiddenChipIndex: 0,
      pushOffsetY: 0,
    });
  });

  it('инлайн-чип скрыт, пока его низ выше 0, даже если активным уже стал блок серии ниже', () => {
    const state = resolveDayBubble([chip('5 сентября', -18, 6), blockDay('5 сентября', 6)], 0);
    expect(state).toEqual({
      label: '5 сентября',
      hiddenChipIndex: 0,
      pushOffsetY: 0,
    });
  });

  it('подъезжающий чип нового дня выталкивает плашку вверх без перекрытия (push-up)', () => {
    // stickyTop = 8, bubbleHeight = 24, PUSH_GAP = 4 → pushLimit = 36; nextChip.top = 20 → -16.
    const state = resolveDayBubble(
      [chip('5 сентября', -200, -176), chip('6 сентября', 20, 44)],
      0,
      { stickyOffsetPx: 8, bubbleHeightPx: 24 },
    );
    expect(state).toEqual({
      label: '5 сентября',
      hiddenChipIndex: -1,
      pushOffsetY: -16,
    });
  });

  it('следующий чип далеко ниже — выталкивания нет', () => {
    const state = resolveDayBubble(
      [chip('5 сентября', -200, -176), chip('6 сентября', 120, 144)],
      0,
    );
    expect(state).toEqual({
      label: '5 сентября',
      hiddenChipIndex: -1,
      pushOffsetY: 0,
    });
  });

  it('alwaysShowTop на границе пакета (hasMore, нет инлайн-чипа) держит дату верхнего блока', () => {
    const state = resolveDayBubble([blockDay('Сегодня', 12)], 0, { alwaysShowTop: true });
    expect(state).toEqual({
      label: 'Сегодня',
      hiddenChipIndex: -1,
      pushOffsetY: 0,
    });
  });

  it('alwaysShowTop при наличии инлайн-чипа чуть ниже top-2 перехватывает его без дубля', () => {
    const state = resolveDayBubble([chip('Сегодня', 14, 38)], 0, { alwaysShowTop: true });
    expect(state).toEqual({
      label: 'Сегодня',
      hiddenChipIndex: 0,
      pushOffsetY: 0,
    });
  });
});

describe('DayBubble', () => {
  it('показывает дату при открытии ленты внизу и совпадает по стилю с DayChip', async () => {
    render(<Harness chips={[{ label: '5 сентября', top: -320, bottom: -296 }]} />);
    const pill = await screen.findByText('5 сентября');
    expect(pill.className).toBe(DAY_PILL_CLASS);
  });

  it('у начала истории обычный чип виден — плашки нет', () => {
    render(<Harness chips={[{ label: '5 сентября', top: 16, bottom: 40 }]} />);
    expect(screen.queryByText('5 сентября')).toBeNull();
  });

  it('при прилипании прячет инлайн-чип от дубля и возвращает видимость при откате вниз', async () => {
    const chips: ChipSpec[] = [{ label: 'Сегодня', top: 4, bottom: 28 }];
    render(<Harness chips={chips} />);
    expect(await screen.findByText('Сегодня')).toBeTruthy();
    expect(screen.getByTestId('chip-Сегодня').style.visibility).toBe('hidden');

    chips[0]!.top = 20;
    chips[0]!.bottom = 44;
    fireEvent.scroll(screen.getByTestId('viewport'));
    await act(async () => {
      await new Promise((r) => window.setTimeout(r, 10));
    });
    expect(screen.queryByText('Сегодня')).toBeNull();
    expect(screen.getByTestId('chip-Сегодня').style.visibility).toBe('');
  });

  it('на прокрутке плавно выталкивает старый день и переключается на новый', async () => {
    const chips: ChipSpec[] = [
      { label: '5 сентября', top: -100, bottom: -76 },
      { label: '6 сентября', top: 20, bottom: 44 },
    ];
    const { container } = render(<Harness chips={chips} />);
    expect(await screen.findByText('5 сентября')).toBeTruthy();
    const bubble = container.querySelector<HTMLElement>('[data-slot="day-bubble"]');
    expect(bubble?.style.transform).toBe('translateY(-16px)');

    chips[0]!.top = -300;
    chips[0]!.bottom = -276;
    chips[1]!.top = -50;
    chips[1]!.bottom = -26;
    fireEvent.scroll(screen.getByTestId('viewport'));

    expect(await screen.findByText('6 сентября')).toBeTruthy();
    expect(screen.queryByText('5 сентября')).toBeNull();
    expect(bubble?.style.transform).toBe('');
  });

  it('учитывает ширину скроллбара вьюпорта — центр плашки совпадает с инлайн-чипом', async () => {
    const { container } = render(
      <Harness chips={[{ label: '5 сентября', top: -320, bottom: -296 }]} />,
    );
    const viewport = screen.getByTestId('viewport');
    Object.defineProperty(viewport, 'offsetWidth', { configurable: true, value: 608 });
    Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 600 });
    fireEvent.scroll(viewport);
    await act(async () => {
      await new Promise((r) => window.setTimeout(r, 10));
    });
    const bubble = container.querySelector<HTMLElement>('[data-slot="day-bubble"]');
    expect(bubble?.style.right).toBe('8px');
  });

  it('loading: сразу показывает спиннер слева от даты и держит минимум 300 мс после конца', async () => {
    vi.useFakeTimers();
    const { container, rerender } = render(
      <Harness chips={[]} markers={[{ label: 'Сегодня', top: 12 }]} hasMore loading />,
    );

    // Спиннер появляется сразу (без задержки) слева от даты.
    const spinner = container.querySelector<HTMLElement>('[data-slot="day-bubble-spinner"]');
    expect(spinner?.dataset.visible).toBe('true');
    expect(screen.getByText('Сегодня')).toBeTruthy();

    // Быстрый ответ сервера за 40 мс: спиннер ещё плавно докручивается до минимума 300 мс.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(40);
    });
    rerender(
      <Harness chips={[]} markers={[{ label: 'Сегодня', top: 12 }]} hasMore loading={false} />,
    );
    expect(
      container.querySelector<HTMLElement>('[data-slot="day-bubble-spinner"]')?.dataset.visible,
    ).toBe('true');

    // По истечении минимума 300 мс спиннер плавно гаснет, дата остаётся.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MIN_SPINNER_VISIBLE_MS);
    });
    expect(
      container.querySelector<HTMLElement>('[data-slot="day-bubble-spinner"]')?.dataset.visible,
    ).toBe('false');
    expect(screen.getByText('Сегодня')).toBeTruthy();
  });
});

describe('DayBubble — окно ленты (#1134)', () => {
  it('чип дня за окном: блок с меткой дня выше кромки держит дату', async () => {
    render(<Harness chips={[]} markers={[{ label: 'Сегодня', top: -120 }]} />);
    expect(await screen.findByText('Сегодня')).toBeTruthy();
  });

  it('перестановка окна (MutationObserver) обновляет дату синхронно без скролла и смены высоты', async () => {
    const { rerender } = render(<Harness chips={[]} markers={[{ label: 'Сегодня', top: -120 }]} />);
    expect(await screen.findByText('Сегодня')).toBeTruthy();

    // Окно переставлено к началу истории: инлайн-чип на top=20, выше маркеров нет.
    rerender(<Harness chips={[{ label: 'Сегодня', top: 20, bottom: 44 }]} markers={[]} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText('Сегодня')).toBeNull();
  });
});

describe('DayChip', () => {
  it('дата-чип помечается для плавающей даты и несёт единый DAY_PILL_CLASS, маркер — нет', () => {
    const { container, rerender } = render(<DayChip label="5 сентября" />);
    const date = container.firstElementChild as HTMLElement;
    expect(date.getAttribute('data-day-chip')).toBe('');
    expect(date.getAttribute('data-day-label')).toBe('5 сентября');
    expect(date.firstElementChild?.className).toBe(DAY_PILL_CLASS);

    rerender(<DayChip label="Непрочитанные сообщения" kind="marker" />);
    const marker = container.firstElementChild as HTMLElement;
    expect(marker.hasAttribute('data-day-chip')).toBe(false);
    expect(marker.hasAttribute('data-day-label')).toBe(false);
    expect(marker.firstElementChild?.className).not.toBe(DAY_PILL_CLASS);
  });
});
