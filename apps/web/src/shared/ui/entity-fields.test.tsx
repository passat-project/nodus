// @vitest-environment jsdom
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { setCurrentUserId } from '../lib/current-user-id.js';
import { EntityFields, FieldRow, useFieldVisibility } from './entity-fields.js';

/**
 * Лестница строки поля (#814, #1539): базовая грамматика карточек задач/писем
 * на узком контейнере (< 21rem) переводит метку над значением (full-width),
 * чтобы значение не сжималось до нескольких пикселей; employee-профиль включает
 * свою явную ступень ниже 22rem контейнера.
 */

afterEach(() => {
  cleanup();
  setCurrentUserId(null);
});
beforeEach(() => {
  localStorage.clear();
});

function rowOf(container: HTMLElement): HTMLElement {
  return container.firstElementChild as HTMLElement;
}

describe('FieldRow — лестница employee-профиля (#814)', () => {
  it('без stackBelow: на узком контейнере 21rem строка становится колонкой (метка над значением)', () => {
    const { container } = render(
      <FieldRow icon={null} label="Метка">
        значение
      </FieldRow>,
    );
    const row = rowOf(container);
    expect(row.className).toContain('flex-wrap');
    expect(row.className).toContain('@max-[21rem]:flex-col');
    expect(row.className).toContain('@max-[21rem]:items-stretch');
    expect(row.className).not.toContain('@max-[22rem]:flex-col');
    const label = row.children[0] as HTMLElement;
    expect(label.className).toContain('@max-[21rem]:w-full');
    const value = row.lastElementChild as HTMLElement;
    expect(value.className).toContain('@max-[21rem]:min-w-0');
    expect(value.className).toContain('@max-[21rem]:w-full');
    expect(value.className).not.toContain('@max-[22rem]:min-w-0');
  });

  it('stackBelow: flex-nowrap, явный stacked ниже 22rem, без 21rem-компенсации', () => {
    const { container } = render(
      <FieldRow icon={null} label="Метка" stackedBelow>
        значение
      </FieldRow>,
    );
    const row = rowOf(container);
    expect(row.className).toContain('flex-nowrap');
    expect(row.className).not.toContain('flex-wrap');
    expect(row.className).toContain('@max-[22rem]:flex-col');
    const value = row.lastElementChild as HTMLElement;
    expect(value.className).toContain('@max-[22rem]:min-w-0');
    expect(value.className).not.toContain('@max-[21rem]:min-w-0');
  });

  it('EntityFields прокидывает порог в строки полей', () => {
    const { container } = render(
      <EntityFields
        defs={[{ key: 'k', icon: null, label: 'Метка', render: () => 'значение' }]}
        storageKey="nodus-test-fields"
        stackBelow="22rem"
      />,
    );
    const row = container.querySelector('.flex-nowrap') as HTMLElement | null;
    expect(row?.className).toContain('@max-[22rem]:flex-col');
  });

  it('сетка полей заполняет ширину панели, а не зажата max-w-4xl (#1397)', () => {
    const { container } = render(
      <EntityFields
        defs={[{ key: 'k', icon: null, label: 'Метка', render: () => 'значение' }]}
        storageKey="nodus-test-fields"
      />,
    );
    const grid = container.firstElementChild as HTMLElement;
    expect(grid.className).toContain('w-full');
    expect(grid.className).toContain('max-w-6xl');
    expect(grid.className).not.toContain('max-w-4xl');
  });
});

describe('useFieldVisibility — ключ на пользователя (AUD-005)', () => {
  it('скрытые поля одного сотрудника не применяются другому', () => {
    setCurrentUserId('u1');
    localStorage.setItem('nodus-test-fields:u1', JSON.stringify(['k']));
    const first = renderHook(() => useFieldVisibility('nodus-test-fields'));
    expect(first.result.current.hiddenKeys).toEqual(['k']);
    first.unmount();

    setCurrentUserId('u2');
    const second = renderHook(() => useFieldVisibility('nodus-test-fields'));
    expect(second.result.current.hiddenKeys).toEqual([]);
    act(() => second.result.current.toggle('k'));
    expect(JSON.parse(localStorage.getItem('nodus-test-fields:u2') ?? '[]')).toEqual(['k']);
    expect(JSON.parse(localStorage.getItem('nodus-test-fields:u1') ?? '[]')).toEqual(['k']);
  });
});
