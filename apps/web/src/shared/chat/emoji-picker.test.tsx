// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { MediaPickerButton } from './media-picker.js';
import { pushRecentEmoji, recentEmojis } from './emoji-picker.js';

/**
 * Медиа-пикер композера (#130 → #143): вкладки «Эмодзи | Стикеры», вкладка
 * эмодзи открывается по умолчанию, грузит данные лениво, клик по эмодзи —
 * onPick + «Недавние» в localStorage; поиск фильтрует. Стикер-вкладка на
 * моках требует MSW-стора — её поведение покрывают интеграционные прогоны.
 */

beforeEach(() => {
  localStorage.clear();
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  // Данные — public JSON (fetch): в jsdom сети нет, отдаём мини-набор.
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) =>
      // Паки стикеров запрашиваются заранее при открытии панели (#1094).
      String(input).includes('/chat/stickers/packs')
        ? new Response(JSON.stringify({ items: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        : new Response(
            JSON.stringify({
              groups: [
                {
                  id: 'smileys',
                  emojis: [
                    { e: '🔥', n: 'fire', s: 'огонь пламя', t: 'огонь' },
                    { e: '😀', n: 'grinning face', s: 'улыбка', t: 'широко улыбается' },
                    { e: '🎉', n: 'party popper' },
                    // Флаг без русских тегов `s` (как 266 из 270 флагов в данных): только `t`.
                    { e: '🇰🇮', n: 'flag: kiribati', t: 'флаг: Кирибати' },
                  ],
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
    ),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});
afterEach(() => {
  cleanup();
});

const PICKED = vi.fn();

function setup() {
  // Стикер-вкладка живёт на TanStack Query — провайдер обязателен.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      {/* Кнопка вне пикера: проверки ухода фокуса и клика мимо (#1112). */}
      <button type="button" aria-label="Вне панели">
        outside
      </button>
      <MediaPickerButton onPickEmoji={PICKED} onPickSticker={vi.fn()}>
        <button type="button" aria-label="Эмодзи">
          smile
        </button>
      </MediaPickerButton>
    </QueryClientProvider>,
  );
}

function emojiButton(emoji: string): Element | null {
  return (
    Array.from(document.body.querySelectorAll('button[aria-label]')).find(
      (b) => b.getAttribute('aria-label') === emoji,
    ) ?? null
  );
}

describe('MediaPickerButton: вкладка эмодзи (#130/#143)', () => {
  it('клик открывает панель; выбор — onPick и «Недавние»', async () => {
    setup();
    fireEvent.click(document.body.querySelector('button[aria-label="Эмодзи"]') as Element);
    // Данные (fetch JSON, стаб с мини-набором) резолвятся в живую сетку.
    await waitFor(
      () => {
        expect(
          Array.from(document.body.querySelectorAll('button[aria-label]')).length,
        ).toBeGreaterThan(2);
      },
      { timeout: 8000 },
    );
    const fire = emojiButton('Огонь');
    expect(fire).not.toBeNull();
    fireEvent.click(fire as Element);
    expect(PICKED).toHaveBeenCalledWith('🔥');
    expect(recentEmojis()[0]).toBe('🔥');
    // Панель живёт после выбора (канон Telegram): «Недавние» сразу в DOM.
    await waitFor(() => {
      const section = Array.from(document.body.querySelectorAll('h3')).find((h) =>
        (h.textContent ?? '').includes('Недавние'),
      );
      expect(section).not.toBeNull();
    });
  }, 30000);

  it('recent-хелперы: дедуп и кап 24', () => {
    pushRecentEmoji('🔥');
    pushRecentEmoji('🎉');
    pushRecentEmoji('🔥');
    expect(recentEmojis()).toEqual(['🔥', '🎉']);
  });

  it('тултипы — русские имена CLDR с заглавной; без t — английское (#165)', async () => {
    setup();
    fireEvent.click(document.body.querySelector('button[aria-label="Эмодзи"]') as Element);
    await waitFor(
      () => {
        expect(emojiButton('Огонь')).not.toBeNull();
      },
      { timeout: 8000 },
    );
    // С заглавной (данные хранят строчными — I15 и никакой автоперевод).
    expect(emojiButton('Широко улыбается')).not.toBeNull();
    // Fallback без русской аннотации (флаг Сарка в реальных данных) —
    // английское имя, тоже с заглавной.
    expect(emojiButton('Party popper')).not.toBeNull();
  }, 30000);

  it('поиск эмодзи поддерживает автосмену раскладки по русским и английским тегам (#1807)', async () => {
    setup();
    fireEvent.click(document.body.querySelector('button[aria-label="Эмодзи"]') as Element);
    await waitFor(
      () => {
        expect(emojiButton('Огонь')).not.toBeNull();
      },
      { timeout: 8000 },
    );
    const search = document.body.querySelector('[role="tablist"] ~ div input') as HTMLInputElement;
    // 'jujym' в QWERTY = 'огонь' в ЙЦУКЕН.
    fireEvent.change(search, { target: { value: 'jujym' } });
    expect(emojiButton('Огонь')).not.toBeNull();
    expect(emojiButton('Широко улыбается')).toBeNull();
    // 'ашку' в ЙЦУКЕН = 'fire' в QWERTY.
    fireEvent.change(search, { target: { value: 'ашку' } });
    expect(emojiButton('Огонь')).not.toBeNull();
    expect(emojiButton('Широко улыбается')).toBeNull();
  }, 30000);

  it('ищет по русскому имени t без тегов s: «кири» и «флаг кирибати» находят флаг Кирибати (#1831)', async () => {
    setup();
    fireEvent.click(document.body.querySelector('button[aria-label="Эмодзи"]') as Element);
    await waitFor(
      () => {
        expect(emojiButton('Огонь')).not.toBeNull();
      },
      { timeout: 8000 },
    );
    const search = document.body.querySelector('[role="tablist"] ~ div input') as HTMLInputElement;
    fireEvent.change(search, { target: { value: 'кири' } });
    expect(emojiButton('Флаг: Кирибати')).not.toBeNull();
    expect(emojiButton('Огонь')).toBeNull();

    // Пунктуация в t («флаг: Кирибати») не мешает фразовому запросу.
    fireEvent.change(search, { target: { value: 'флаг кирибати' } });
    expect(emojiButton('Флаг: Кирибати')).not.toBeNull();

    // Английское имя n по-прежнему ищется.
    fireEvent.change(search, { target: { value: 'flag kiribati' } });
    expect(emojiButton('Флаг: Кирибати')).not.toBeNull();

    // Запрос только из пунктуации не должен совпадать со всеми эмодзи.
    fireEvent.change(search, { target: { value: ':' } });
    expect(emojiButton('Огонь')).toBeNull();
    expect(emojiButton('Флаг: Кирибати')).toBeNull();
    expect(document.body.textContent).toContain(ui.chat.emojiNothingFound);
  }, 30000);

  it('вкладки переключаются: «Стикеры» выбирается, эмодзи скрываются', async () => {
    setup();
    fireEvent.click(document.body.querySelector('button[aria-label="Эмодзи"]') as Element);
    await waitFor(
      () => {
        expect(emojiButton('Огонь')).not.toBeNull();
      },
      { timeout: 8000 },
    );
    const stickerTab = Array.from(document.body.querySelectorAll('[role="tab"]')).find((t) =>
      t.textContent?.includes('Стикеры'),
    );
    expect(stickerTab).not.toBeNull();
    fireEvent.click(stickerTab as Element);
    // Вкладка эмодзи размонтирована: сетка эмодзи ушла.
    expect(emojiButton('fire')).toBeNull();
  }, 30000);

  it('вкладка стикеров после первого открытия не перемонтируется (#1094)', async () => {
    setup();
    fireEvent.click(document.body.querySelector('button[aria-label="Эмодзи"]') as Element);
    const tab = (name: string) =>
      Array.from(document.body.querySelectorAll('[role="tab"]')).find((t) =>
        t.textContent?.includes(name),
      ) as Element;
    await waitFor(() => expect(tab('Стикеры')).toBeTruthy(), { timeout: 8000 });
    fireEvent.click(tab('Стикеры'));
    const panel = await waitFor(
      () => {
        const found = Array.from(document.body.querySelectorAll('span')).find((el) =>
          el.textContent?.includes('Пока нет ни одного стикера'),
        );
        expect(found).toBeTruthy();
        return found as Element;
      },
      { timeout: 8000 },
    );
    fireEvent.click(tab('Эмодзи'));
    fireEvent.click(tab('Стикеры'));
    // Тот же DOM-узел: вкладка не создавалась заново — стикеры не грузятся повторно.
    expect(panel.isConnected).toBe(true);
  }, 30000);
});

/**
 * Наведение vs нажатие (#1111) и пути закрытия панели (#1112): панель
 * открывается и наведением (250 мс), и кликом. Клик по кнопке, когда панель
 * уже открыта наведением, НЕ закрывает её (пинит, канон #288) — иначе
 * нажатие сразу после наведения выглядело как мгновенное закрытие. Нажатие
 * кнопки мыши отменяет ещё не сработавшее открытие; возврат курсора отменяет
 * закрытие; grace ухода — 500 мс (#821). Фокус в поле после вставки глифа
 * панель не гасит (#1112), Esc и клик мимо — гасят.
 * React синтезирует enter/leave из mouseover/mouseout — шлём их, не mouseEnter.
 */
describe('MediaPickerButton: наведение, нажатие и фокус (#1111/#1112)', () => {
  const HOVER_OPEN_MS = 250;
  const CLOSE_GRACE_MS = 500;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const trigger = () => document.body.querySelector('button[aria-label="Эмодзи"]') as HTMLElement;
  const panel = () => document.body.querySelector('[role="tablist"]');
  const enter = (init: MouseEventInit = {}) =>
    fireEvent.mouseOver(trigger(), { relatedTarget: document.body, ...init });
  const leave = () => fireEvent.mouseOut(trigger(), { relatedTarget: document.body });
  const tick = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms);
    });

  it('наведение открывает панель через 250 мс', () => {
    setup();
    enter();
    tick(HOVER_OPEN_MS - 1);
    expect(panel()).toBeNull();
    tick(1);
    expect(panel()).not.toBeNull();
  });

  it('клик по кнопке не закрывает панель, открытую наведением (репро #1111)', () => {
    setup();
    enter();
    tick(HOVER_OPEN_MS);
    expect(panel()).not.toBeNull();
    // Клик «пинит»: панель остаётся, а не вспыхивает и исчезает.
    fireEvent.click(trigger());
    expect(panel()).not.toBeNull();
    // Повторный клик по закреплённой панели — обычное закрытие.
    fireEvent.click(trigger());
    expect(panel()).toBeNull();
  });

  it('нажатие до срабатывания наведения отменяет hover-открытие', () => {
    setup();
    enter();
    tick(100);
    fireEvent.pointerDown(trigger());
    tick(HOVER_OPEN_MS); // без отмены таймер открыл бы панель на 250-й мс
    expect(panel()).toBeNull();
    fireEvent.click(trigger());
    expect(panel()).not.toBeNull();
  });

  it('возврат курсора на кнопку отменяет запланированное закрытие', () => {
    setup();
    enter();
    tick(HOVER_OPEN_MS);
    leave();
    tick(CLOSE_GRACE_MS - 100);
    enter();
    tick(CLOSE_GRACE_MS * 2);
    expect(panel()).not.toBeNull();
  });

  it('уход курсора закрывает панель через полсекунды', () => {
    setup();
    enter();
    tick(HOVER_OPEN_MS);
    leave();
    tick(CLOSE_GRACE_MS - 1);
    expect(panel()).not.toBeNull();
    tick(1);
    expect(panel()).toBeNull();
  });

  it('панель, открытая кликом, от ухода курсора не закрывается', () => {
    setup();
    fireEvent.click(trigger());
    expect(panel()).not.toBeNull();
    leave();
    tick(CLOSE_GRACE_MS * 2);
    expect(panel()).not.toBeNull();
  });

  it('перетаскивание выделения через кнопку панель не открывает (#620)', () => {
    setup();
    enter({ buttons: 1 });
    tick(HOVER_OPEN_MS);
    expect(panel()).toBeNull();
  });

  it('уход фокуса из панели её не закрывает (#130: эмодзи ставят серией)', () => {
    setup();
    fireEvent.click(trigger());
    // Фокус внутри панели (поиск эмодзи) — как после клика по глифу.
    const search = document.body.querySelector('[role="tablist"] ~ div input') as HTMLElement;
    expect(search).not.toBeNull();
    act(() => {
      search.focus();
    });
    // Вставка глифа возвращает фокус в поле композера: non-modal Radix
    // закрывал панель по focusOutside — серия эмодзи рвалась (#1112).
    const outside = document.body.querySelector('button[aria-label="Вне панели"]') as HTMLElement;
    act(() => {
      outside.focus();
    });
    expect(panel()).not.toBeNull();
  });

  it('Esc закрывает панель (#1112: прочие пути закрытия не задеты)', () => {
    setup();
    fireEvent.click(trigger());
    expect(panel()).not.toBeNull();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(panel()).toBeNull();
  });

  it('клик мимо панели закрывает её (#1112: прочие пути закрытия не задеты)', () => {
    setup();
    fireEvent.click(trigger());
    expect(panel()).not.toBeNull();
    tick(1); // Radix вешает слушатель pointerdown после тика эффекта
    const outside = document.body.querySelector('button[aria-label="Вне панели"]') as HTMLElement;
    // deferPointerDownOutside у Radix: левый клик закрывает на click, не на pointerdown.
    fireEvent.pointerDown(outside);
    fireEvent.pointerUp(outside);
    fireEvent.click(outside);
    tick(1);
    expect(panel()).toBeNull();
  });
});
