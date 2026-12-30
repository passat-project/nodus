// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import {
  inlineFieldsMinWidth,
  measureCompactBarMinWidth,
  resolveAutoDataWidths,
} from './use-action-bar-width.js';

function mockBox(el: HTMLElement, width: number, height = 45) {
  el.getBoundingClientRect = () =>
    ({
      width,
      height,
      top: 0,
      left: 0,
      right: width,
      bottom: height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
}

/** Юнит-тесты компактного минимума бара и базовой ширины однострочных полей (#2067). */
describe('measureCompactBarMinWidth и inlineFieldsMinWidth (#2067)', () => {
  it('считает точный компактный минимум: primary + иконка со стрелкой + запущенный таймер', () => {
    const container = document.createElement('div');
    container.style.paddingLeft = '25px';
    container.style.paddingRight = '25px';

    const row = document.createElement('div');
    row.style.display = 'flex';
    row.style.columnGap = '7.5px';
    container.appendChild(row);

    const primary = document.createElement('button');
    primary.setAttribute('data-action-primary', '');
    primary.setAttribute('data-bar-slot', 'primary');
    mockBox(primary, 160, 45);

    const secondaryGroup = document.createElement('div');
    secondaryGroup.setAttribute('role', 'group');
    secondaryGroup.setAttribute('data-bar-slot', 'secondary');
    mockBox(secondaryGroup, 185, 45);
    const secAction = document.createElement('button');
    mockBox(secAction, 150, 45);
    const secTrigger = document.createElement('button');
    mockBox(secTrigger, 35, 45);
    secondaryGroup.append(secAction, secTrigger);

    const spacer = document.createElement('span');
    spacer.setAttribute('data-bar-spacer', '');
    mockBox(spacer, 50, 1);

    const timer = document.createElement('span');
    timer.setAttribute('data-action-timer', '');
    mockBox(timer, 155, 45);
    const timerMain = document.createElement('button');
    const timerStop = document.createElement('button');
    timer.append(timerMain, timerStop);

    row.append(primary, secondaryGroup, spacer, timer);

    // 50 (padding) + 160 (primary) + (45 + 35) (split icon+arrow) + (45 + 40) (running timer)
    // + 2 * 7.5 (gaps) + 8 (запас) = 398
    expect(measureCompactBarMinWidth(container)).toBe(398);

    // Остановленный таймер (1 кнопка): на 40 px меньше → 358
    timer.removeChild(timerStop);
    expect(measureCompactBarMinWidth(container)).toBe(358);
  });

  it('учитывает ведущий немаркированный бейдж закрытого статуса перед primary и таймером (#2067)', () => {
    const container = document.createElement('div');
    container.style.paddingLeft = '25px';
    container.style.paddingRight = '25px';
    const row = document.createElement('div');
    row.style.display = 'flex';
    row.style.columnGap = '6px';
    container.appendChild(row);

    // Бейдж финального статуса стоит ПЕРВЫМ в DOM, до всех маркированных слотов.
    const closedBadge = document.createElement('span');
    mockBox(closedBadge, 140, 45);
    const primary = document.createElement('button');
    primary.setAttribute('data-action-primary', '');
    primary.setAttribute('data-bar-slot', 'primary');
    mockBox(primary, 130, 45);
    const timer = document.createElement('span');
    timer.setAttribute('data-action-timer', '');
    mockBox(timer, 90, 45);
    timer.append(document.createElement('button'));

    row.append(closedBadge, primary, timer);

    // 50 (padding) + 140 (closedBadge) + 130 (primary) + 45 (compact timer) + 2*6 (gaps) + 8 = 385
    expect(measureCompactBarMinWidth(container)).toBe(385);
  });

  it('resolveAutoDataWidths поднимает пол до compactMinWidth и базовую ширину до minAutoWidth', () => {
    expect(
      resolveAutoDataWidths({
        requiredActionW: 498,
        primaryMinWidth: 218,
        compactMinWidth: 398,
        minAutoWidth: 590,
        rowWidth: 1400,
        userWidth: undefined,
      }),
    ).toEqual({ dataPref: 590, dataMin: 590, minWidth: 398 });

    // При ручной ширине меньше пола панель не опускается ниже compactMinWidth (398).
    expect(
      resolveAutoDataWidths({
        requiredActionW: 498,
        primaryMinWidth: 218,
        compactMinWidth: 398,
        minAutoWidth: 590,
        rowWidth: 1400,
        userWidth: 320,
      }),
    ).toEqual({ dataPref: 398, dataMin: 398, minWidth: 398 });
  });

  it('inlineFieldsMinWidth масштабируется от корневого font-size (--ui-scale)', () => {
    const prevFontSize = document.documentElement.style.fontSize;
    try {
      document.documentElement.style.fontSize = '20px';
      expect(inlineFieldsMinWidth(true)).toBe(590);
      expect(inlineFieldsMinWidth(false)).toBe(510);

      document.documentElement.style.fontSize = '16px';
      expect(inlineFieldsMinWidth(true)).toBe(472);
      expect(inlineFieldsMinWidth(false)).toBe(408);
    } finally {
      document.documentElement.style.fontSize = prevFontSize;
    }
  });
});
