// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CustomFieldRef } from '@nodus/contracts';

import { MultiRefChips } from './multi-ref-chips.js';

afterEach(cleanup);

/** Генерирует карту ссылок для 7 проектов (один из них архивный). */
function makeRefs(count: number): ReadonlyMap<string, CustomFieldRef> {
  return new Map(
    Array.from({ length: count }, (_, idx) => {
      const id = `p-${idx + 1}`;
      return [
        id,
        {
          kind: 'project' as const,
          id,
          name: `Проект №${idx + 1}`,
          hint: `2026-0${idx + 1}`,
          avatarUrl: null,
          archived: idx === count - 1,
          color: null,
        },
      ];
    }),
  );
}

describe('MultiRefChips (#1748)', () => {
  it('при пустом массиве показывает «Не задано»', () => {
    render(<MultiRefChips type="project" label="Активные проекты" ids={[]} refs={new Map()} />);
    expect(screen.getByText('Не задано')).toBeTruthy();
  });

  it('при 1 значении показывает чистое значение с шифром без счётчика +N', () => {
    const refs = makeRefs(1);
    render(<MultiRefChips type="project" label="Активные проекты" ids={['p-1']} refs={refs} />);
    expect(screen.getByText('2026-01')).toBeTruthy();
    expect(screen.getByText('Проект №1')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^\+/ })).toBeNull();
  });

  it('при 7 значениях показывает первое значение + счётчик +6 и по клику открывает поповер с поиском', () => {
    const refs = makeRefs(7);
    const ids = [...refs.keys()];
    render(<MultiRefChips type="project" label="Активные проекты" ids={ids} refs={refs} />);

    const trigger = screen.getByRole('button', { name: '+6' });
    fireEvent.click(trigger);

    expect(screen.getByText('Проект №7')).toBeTruthy();
    expect(screen.getByText('архив')).toBeTruthy();

    const search = screen.getByRole('textbox');
    fireEvent.change(search, { target: { value: 'Проект №5' } });
    expect(screen.getByText('Проект №5')).toBeTruthy();
    expect(screen.queryByText('Проект №3')).toBeNull();
  });

  it('в режиме редактора клик по +N вызывает onOpenPicker вместо read-only поповера', () => {
    const refs = makeRefs(3);
    const onOpenPicker = vi.fn();
    render(
      <MultiRefChips
        type="project"
        label="Активные проекты"
        ids={['p-1', 'p-2', 'p-3']}
        refs={refs}
        onOpenPicker={onOpenPicker}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '+2' }));
    expect(onOpenPicker).toHaveBeenCalledTimes(1);
  });
});
