// @vitest-environment jsdom
import { useRef } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DayBubble,
  LOADING_SPINNER_DELAY_MS,
  resolveDayBubble,
  type DayBubbleMarker,
} from './day-bubble.js';
import { DayChip } from './day-chip.js';

/** Плавающая дата (#997, модель Telegram): чистая геометрия, прилипание без
 *  дубля, push-up на смене дня, MutationObserver окна и спиннер догрузки. */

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
}: {
  chips: ChipSpec[];
  markers?: BlockMarkerSpec[];
  loading?: boolean;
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
      <DayBubble viewportRef={viewportRef} loading={loading} />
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

  it('чип на линии прилипания или ниже — плашки нет, не дублируем', () => {
    expect(resolveDayBubble([chip('5 сентября', 16, 40)], 0).label).toBeNull();
    expect(resolveDayBubble([chip('5 сентября', 8, 32)], 0).label).toBeNull();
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

  it('pinFirstChip на scrollTop = 0 перехватывает верхний видимый чип без дубля', () => {
    const state = resolveDayBubble([chip('Сегодня', 8, 32)], 0, { pinFirstChip: true });
    expect(state).toEqual({
      label: 'Сегодня',
      hiddenChipIndex: 0,
      pushOffsetY: 0,
    });
  });
});

describe('DayBubble', () => {
  it('показывает дату при открытии ленты внизу', async () => {
    render(<Harness chips={[{ label: '5 сентября', top: -320, bottom: -296 }]} />);
    expect(await screen.findByText('5 сентября')).toBeTruthy();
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

  it('loading: не мигает до задержки, после 150 мс рисует спиннер слева от даты', async () => {
    vi.useFakeTimers();
    const chips: ChipSpec[] = [{ label: 'Сегодня', top: 8, bottom: 32 }];
    const { container, rerender } = render(<Harness chips={chips} loading />);

    // Быстрая подгрузка (< 150 мс): ни плашки, ни спиннера.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LOADING_SPINNER_DELAY_MS - 30);
    });
    expect(container.querySelector('[data-slot="day-bubble-spinner"]')).toBeNull();

    // Задержка прошла: плашка перехватывает верхний чип и показывает спиннер слева.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(container.querySelector('[data-slot="day-bubble-spinner"]')).not.toBeNull();
    expect(screen.getByText('Сегодня')).toBeTruthy();
    expect(screen.getByTestId('chip-Сегодня').style.visibility).toBe('hidden');

    // Загрузка завершилась: спиннер уходит, инлайн-чип снова видим.
    rerender(<Harness chips={chips} loading={false} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20);
    });
    expect(container.querySelector('[data-slot="day-bubble-spinner"]')).toBeNull();
    expect(screen.getByTestId('chip-Сегодня').style.visibility).toBe('');
  });
});

describe('DayBubble — окно ленты (#1134)', () => {
  it('чип дня за окном: блок с меткой дня выше кромки держит дату', async () => {
    render(<Harness chips={[]} markers={[{ label: 'Сегодня', top: -120 }]} />);
    expect(await screen.findByText('Сегодня')).toBeTruthy();
  });

  it('перестановка окна (MutationObserver) обновляет дату без скролла и смены высоты', async () => {
    const { rerender } = render(<Harness chips={[]} markers={[{ label: 'Сегодня', top: -120 }]} />);
    expect(await screen.findByText('Сегодня')).toBeTruthy();

    // Окно переставлено к верху истории: инлайн-чип на top=20, выше маркеров нет.
    rerender(<Harness chips={[{ label: 'Сегодня', top: 20, bottom: 44 }]} markers={[]} />);
    await act(async () => {
      await new Promise((r) => window.setTimeout(r, 20));
    });
    expect(screen.queryByText('Сегодня')).toBeNull();
  });
});

describe('DayChip', () => {
  it('дата-чип помечается для плавающей даты, служебный маркер — нет', () => {
    const { container, rerender } = render(<DayChip label="5 сентября" />);
    const date = container.firstElementChild as HTMLElement;
    expect(date.getAttribute('data-day-chip')).toBe('');
    expect(date.getAttribute('data-day-label')).toBe('5 сентября');

    rerender(<DayChip label="Непрочитанные сообщения" kind="marker" />);
    const marker = container.firstElementChild as HTMLElement;
    expect(marker.hasAttribute('data-day-chip')).toBe(false);
    expect(marker.hasAttribute('data-day-label')).toBe(false);
  });
});
